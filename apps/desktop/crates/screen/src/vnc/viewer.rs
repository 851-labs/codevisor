use super::{
    frame::Frame,
    input,
    lease::Lease,
    output::Output,
    quality::{Reporter, Traffic},
    refresh::Refresh,
    resize::{self, Requested},
};
use crate::{
    api::Target,
    clipboard::{ClipboardAction, Sharing, Transfer},
    session::{Access, Command, Pictures, Updates},
};
use anyhow::Result;
use rfb::{VncClient, VncEvent, X11Event};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::{io::AsyncWriteExt, sync::watch, time::Instant};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Preview,
    Negotiated,
    Direct,
}

impl Mode {
    pub(super) fn local_pointer(self) -> bool {
        self != Self::Preview
    }

    pub(super) fn for_target(target: &Target, lease: bool) -> Self {
        match target {
            Target::Desktop if lease => Self::Negotiated,
            Target::Desktop => Self::Direct,
            _ => Self::Preview,
        }
    }
}

pub(super) struct Viewer<'a> {
    vnc: &'a VncClient,
    updates: &'a Updates,
    wire: Output,
    mode: Mode,
    display: &'a str,
    changes: watch::Sender<Requested>,
    initial: Option<(u16, u16)>,
    frame: Frame,
    refresh: Refresh,
    quality: Reporter,
    control: Lease,
    buttons: u8,
    relay: bool,
    clip: Option<String>,
    transfer: Option<Transfer>,
}

impl<'a> Viewer<'a> {
    pub fn new(
        vnc: &'a VncClient,
        updates: &'a Updates,
        wire: Output,
        mode: Mode,
        display: &'a str,
        changes: watch::Sender<Requested>,
    ) -> Self {
        Self {
            vnc,
            updates,
            wire,
            mode,
            display,
            changes,
            initial: None,
            frame: Frame::default(),
            refresh: Refresh::new(Instant::now()),
            quality: Reporter::new(),
            control: Lease::default(),
            buttons: 0,
            relay: false,
            clip: None,
            transfer: None,
        }
    }

    pub async fn start(&mut self) -> Result<()> {
        self.updates.send_modify(|s| {
            s.step = "Waiting for the screen…";
            s.metrics.route = "WebSocket";
            s.metrics.format = self.quality.level.description();
        });
        if self.mode == Mode::Negotiated {
            self.wire.send(json!({"type":"release"})).await?;
        }
        Ok(())
    }

    pub fn frame(&mut self, event: VncEvent) -> Result<()> {
        if let VncEvent::Text(text) = event {
            self.clip =
                (self.control.granted && !self.relay && text.len() <= crate::clipboard::LIMIT)
                    .then_some(text);
            return Ok(());
        }
        let layout = matches!(
            event,
            VncEvent::SetResolution(_) | VncEvent::DesktopUpdate(_)
        );
        self.refresh.received(&event);
        if let VncEvent::SetCursor(rect, pixels) = event {
            if self.mode.local_pointer() {
                crate::cursor::RemoteCursor::vnc(self.updates, rect, pixels);
            }
            return Ok(());
        }
        self.frame.update(event)?;
        if layout && self.mode != Mode::Preview {
            let (w, h) = self.frame.pixels.dimensions();
            if w > 0 && h > 0 {
                self.initial.get_or_insert((w as u16, h as u16));
            }
            let supported = self
                .vnc
                .desktop_layout()
                .as_ref()
                .is_some_and(|layout| resize::supported(self.display, layout));
            self.updates.send_if_modified(|s| {
                let resizable = supported && s.resize_issue.is_none();
                let changed = s.resizable != resizable;
                s.resizable = resizable;
                changed
            });
        }
        Ok(())
    }

    pub fn next_tick(&self) -> Instant {
        let mut next = self.refresh.next();
        if let Some(deadline) = self.control.deadline() {
            next = next.min(deadline);
        }
        if let Some(transfer) = &self.transfer {
            next = next.min(transfer.deadline());
        }
        next
    }

    pub async fn tick(
        &mut self,
        traffic: &Mutex<Traffic>,
        pictures: &Pictures,
        now: Instant,
    ) -> Result<()> {
        if let Some(cancel) = Transfer::expire(&mut self.transfer, self.updates, now) {
            self.wire.send(clipboard_frame(cancel)).await?;
        }
        if self.control.expire(now) {
            self.wire.send(json!({"type":"release"})).await?;
            self.updates.send_modify(|s| {
                s.access = Access::Denied("The host did not grant control. Try again.".into())
            });
        }
        if !self.refresh.take(now) {
            return Ok(());
        }
        let picture = self.frame.snapshot();
        let stats = traffic.lock().unwrap().snapshot(picture.is_some());
        if self.quality.observe(stats, picture.is_some(), self.updates) {
            self.wire
                .quality(stats.level, self.mode.local_pointer())
                .await?;
        }
        if let Some(picture) = picture {
            pictures.send_replace(Some(Arc::new(picture)));
        }
        self.vnc.input(X11Event::Refresh).await?;
        Ok(())
    }

    pub async fn message(&mut self, event: Value) -> Result<()> {
        if self.mode == Mode::Preview {
            return Ok(());
        }
        match event["type"].as_str() {
            Some("clipboard-host") if !self.relay && event["richContent"] == true => {
                self.relay = true;
                self.clip = None;
                self.updates.send_modify(|view| view.sharing = Sharing::Off);
                self.wire.send(clipboard_mode(false)).await?;
            }
            Some("clipboard") if self.relay && self.control.granted && event["version"] == 1 => {
                if let Some(reply) =
                    Transfer::receive(&mut self.transfer, &event["message"], self.updates)
                {
                    self.wire.send(clipboard_frame(reply)).await?;
                }
            }
            Some("granted") if self.control.grant() => {
                self.updates.send_modify(|s| s.access = Access::Granted);
            }
            Some("revoked") if self.control.granted => {
                self.control.release();
                self.stop_clipboard().await?;
                self.buttons = 0;
                let name = event["by"].as_str().unwrap_or("Another viewer");
                self.updates
                    .send_modify(|s| s.access = Access::Denied(format!("{name} took control.")));
            }
            _ => {}
        }
        Ok(())
    }

    async fn control(&mut self, request: Option<u64>) -> Result<()> {
        let wanted = request.is_some();
        let negotiated = self.mode == Mode::Negotiated;
        let Some(access) = self.control.set(wanted, negotiated, Instant::now()) else {
            return Ok(());
        };
        self.stop_clipboard().await?;
        self.buttons = 0;
        if negotiated {
            self.wire
                .send(if wanted {
                    json!({"type":"request","name":"Codevisor Desktop"})
                } else {
                    json!({"type":"release"})
                })
                .await?;
        }
        self.updates.send_modify(|s| {
            s.request = request;
            s.access = access;
        });
        Ok(())
    }

    async fn clipboard(&mut self, action: ClipboardAction) -> Result<()> {
        if self.relay {
            let (next, msg) = Transfer::start(action, true);
            self.transfer = Some(next);
            self.updates.send_modify(|s| s.clipboard_busy = true);
            self.wire.send(clipboard_frame(msg)).await?;
        } else {
            match action {
                ClipboardAction::Publish(..) => return Ok(()),
                ClipboardAction::Send(text) => self.vnc.input(X11Event::CopyText(text)).await?,
                ClipboardAction::Get => self.updates.send_modify(|s| {
                    if let Some(text) = self.clip.clone() {
                        s.clipboard = Some(Arc::new(text))
                    } else {
                        s.notice = Some("No clipboard text received yet.".into())
                    }
                }),
            }
        }
        Ok(())
    }

    async fn stop_clipboard(&mut self) -> Result<()> {
        self.clip = None;
        let stopped = Sharing::stop(&mut self.transfer, self.updates);
        if stopped.sharing {
            self.wire.send(clipboard_mode(false)).await?;
        }
        if let Some(cancel) = stopped.cancel {
            self.wire.send(clipboard_frame(cancel)).await?;
        }
        Ok(())
    }

    pub async fn command(&mut self, cmd: Command) -> Result<()> {
        if self.mode == Mode::Preview {
            return Ok(());
        }
        match cmd {
            Command::Control(request) => self.control(request).await?,
            Command::Input(input) if self.control.granted => {
                let packet =
                    input::encode(input, self.frame.pixels.dimensions(), &mut self.buttons);
                self.wire.write_all(&packet).await?;
            }
            Command::Resize(size, scale) => {
                let view = self.updates.borrow();
                let default = view
                    .display()
                    .and_then(|d| d.default_width.zip(d.default_height));
                let size = view
                    .resizable
                    .then(|| size.or(default).or(self.initial))
                    .flatten();
                self.changes
                    .send_modify(|requested| requested.resize(size, scale));
            }
            Command::Scale(scale)
                if self
                    .updates
                    .borrow()
                    .display()
                    .is_some_and(|d| d.scales.contains(&scale)) =>
            {
                self.changes
                    .send_modify(|requested| requested.set_scale(scale));
            }
            Command::ShareClipboard(Some(mode))
                if self.relay && self.control.granted && self.transfer.is_none() =>
            {
                if Sharing::start(self.updates, mode) {
                    self.wire.send(clipboard_mode(true)).await?;
                }
            }
            Command::ShareClipboard(None) if self.relay && self.control.granted => {
                self.stop_clipboard().await?;
            }
            Command::Clipboard(action)
                if self.control.granted
                    && self.transfer.is_none()
                    && action.allowed(&self.updates.borrow()) =>
            {
                self.clipboard(action).await?;
            }
            _ => {}
        }
        Ok(())
    }
}

fn clipboard_mode(sharing: bool) -> Value {
    json!({"type":"clipboard-viewer","sharing":sharing})
}

fn clipboard_frame(message: Value) -> Value {
    json!({"type":"clipboard","version":1,"message":message})
}

#[cfg(test)]
mod tests;
