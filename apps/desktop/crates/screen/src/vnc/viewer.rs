use super::{
    frame::Frame,
    input,
    lease::Lease,
    output::Output,
    quality::{Reporter, Traffic},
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
        self.refresh_pointer().await
    }

    async fn refresh_pointer(&mut self) -> Result<()> {
        self.wire
            .quality(self.quality.level, self.control.granted)
            .await?;
        self.vnc.input(X11Event::FullRefresh).await?;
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

    pub async fn tick(&mut self, traffic: &Mutex<Traffic>, pictures: &Pictures) -> Result<()> {
        if let Some(cancel) = Transfer::expire(&mut self.transfer, self.updates) {
            self.wire.send(clipboard_frame(cancel)).await?;
        }
        if self.control.expire(Instant::now()) {
            self.wire.send(json!({"type":"release"})).await?;
            self.updates.send_modify(|s| {
                s.access = Access::Denied("The host did not grant control. Try again.".into())
            });
        }
        let picture = self.frame.snapshot();
        let stats = traffic.lock().unwrap().snapshot(picture.is_some());
        if self.quality.observe(stats, picture.is_some(), self.updates) {
            self.wire.quality(stats.level, self.control.granted).await?;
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
                self.refresh_pointer().await?;
            }
            Some("revoked") if self.control.granted => {
                self.control.release();
                self.stop_clipboard().await?;
                self.buttons = 0;
                let name = event["by"].as_str().unwrap_or("Another viewer");
                self.updates
                    .send_modify(|s| s.access = Access::Denied(format!("{name} took control.")));
                self.refresh_pointer().await?;
            }
            _ => {}
        }
        Ok(())
    }

    async fn control(&mut self, request: Option<u64>) -> Result<()> {
        let granted = self.control.granted;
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
        if granted != self.control.granted {
            self.refresh_pointer().await?;
        }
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
            Command::ShareClipboard(true)
                if self.relay
                    && self.control.granted
                    && self.transfer.is_none()
                    && Sharing::start(self.updates) =>
            {
                self.wire.send(clipboard_mode(true)).await?;
            }
            Command::ShareClipboard(false) if self.relay && self.control.granted => {
                self.stop_clipboard().await?;
            }
            Command::Clipboard(action)
                if self.control.granted
                    && self.transfer.is_none()
                    && self.updates.borrow().sharing.manual() =>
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
mod tests {
    use super::*;
    use crate::{
        input::{Input, Pointer},
        vnc::quality::Level,
    };
    use futures::StreamExt;
    use rfb::PixelFormat;
    use tokio::io::{DuplexStream, duplex};
    use tokio_tungstenite::tungstenite::Message;

    async fn fixture() -> (DuplexStream, VncClient) {
        let (stream, mut data) = duplex(4096);
        let mut transcript = b"RFB 003.008\n\x01\x01\0\0\0\0\0\x04\0\x03".to_vec();
        transcript.extend(Vec::<u8>::from(PixelFormat::bgra()));
        transcript.extend(b"\0\0\0\x04Test");
        data.write_all(&transcript).await.unwrap();
        let vnc = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            crate::vnc::negotiate(stream),
        )
        .await
        .unwrap()
        .unwrap();
        (data, vnc)
    }

    #[tokio::test]
    async fn preview_requests_pixels_but_never_negotiates_control_or_shares_clipboard() {
        use futures::FutureExt;
        let (_data, vnc) = fixture().await;
        let target = Target::ComputerUse(uuid::Uuid::from_u128(2));
        let display = target.display_id().unwrap();
        for lease in [false, true] {
            let (updates, state) = watch::channel(Default::default());
            let (wire, mut output) = Output::channel();
            let (changes, requested) = watch::channel(Requested::default());
            let mode = Mode::for_target(&target, lease);
            let mut viewer = Viewer::new(&vnc, &updates, wire, mode, &display, changes);
            viewer.start().await.unwrap();
            assert_eq!(
                output.next().now_or_never().flatten(),
                Some(Message::binary(Level::Lossless.encodings(false)))
            );
            let rect = rfb::Rect {
                x: 0,
                y: 0,
                width: 4,
                height: 3,
            };
            viewer
                .frame(VncEvent::SetResolution(rfb::Screen {
                    width: 4,
                    height: 3,
                }))
                .unwrap();
            viewer.frame(VncEvent::RawImage(rect, vec![7; 48])).unwrap();
            let (pictures, frames) = watch::channel(None);
            viewer.tick(&Mutex::default(), &pictures).await.unwrap();
            let picture = frames.borrow().clone().unwrap();
            assert_eq!(
                picture.stripes[0].as_bytes(0).unwrap(),
                [7, 7, 7, 255].repeat(12)
            );

            viewer.command(Command::Control(Some(1))).await.unwrap();
            viewer.message(json!({"type":"granted"})).await.unwrap();
            let pointer = Pointer { x: 0.25, y: 0.5 };
            viewer
                .command(Command::Input(Input::Button(pointer, 0, true, 1, 0)))
                .await
                .unwrap();
            viewer
                .message(json!({"type":"clipboard-host","richContent":true}))
                .await
                .unwrap();
            viewer.command(Command::ShareClipboard(true)).await.unwrap();
            viewer.frame(VncEvent::Text("ignored".into())).unwrap();
            viewer
                .command(Command::Clipboard(ClipboardAction::Get))
                .await
                .unwrap();
            viewer
                .command(Command::Resize(Some((800, 600)), None))
                .await
                .unwrap();
            assert_eq!(state.borrow().access, Access::Viewing);
            assert!(state.borrow().clipboard.is_none());
            assert!(!state.borrow().sharing.available());
            assert!(!requested.has_changed().unwrap());
            assert!(output.next().now_or_never().is_none());
        }
    }

    #[tokio::test]
    async fn input_and_opted_in_clipboard_sharing_track_the_current_vnc_grant() {
        use futures::FutureExt;
        let (_data, vnc) = fixture().await;
        let (updates, state) = watch::channel(Default::default());
        let (wire, mut output) = Output::channel();
        let (changes, _) = watch::channel(Requested::default());
        let mut viewer = Viewer::new(&vnc, &updates, wire, Mode::Negotiated, "vnc:2", changes);
        viewer.start().await.unwrap();
        let release = Message::text(json!({"type":"release"}).to_string());
        let encodings = |local| Message::binary(Level::Lossless.encodings(local));
        assert_eq!(output.next().now_or_never().flatten(), Some(release));
        assert_eq!(
            output.next().now_or_never().flatten(),
            Some(encodings(false))
        );
        viewer
            .frame(VncEvent::SetResolution(rfb::Screen {
                width: 4,
                height: 3,
            }))
            .unwrap();
        let click = || Command::Input(Input::Button(Pointer { x: 1., y: 0. }, 0, true, 1, 0));
        viewer.command(Command::Control(Some(3))).await.unwrap();
        assert_eq!(state.borrow().access, Access::Requesting);
        assert!(matches!(
            output.next().now_or_never().flatten(),
            Some(Message::Text(_))
        ));
        viewer.command(click()).await.unwrap();
        assert!(output.next().now_or_never().is_none());
        viewer.message(json!({"type":"granted"})).await.unwrap();
        assert_eq!(state.borrow().access, Access::Granted);
        assert_eq!(
            output.next().now_or_never().flatten(),
            Some(encodings(true))
        );
        viewer.command(click()).await.unwrap();
        assert_eq!(
            output.next().now_or_never().flatten(),
            Some(Message::binary(vec![5, 1, 0, 3, 0, 0]))
        );
        updates.send_modify(|view| view.phase = crate::session::Phase::Live);
        viewer.command(Command::ShareClipboard(true)).await.unwrap();
        assert!(output.next().now_or_never().is_none());
        viewer
            .message(json!({"type":"clipboard-host","richContent":true}))
            .await
            .unwrap();
        let sharing =
            |on| Message::text(json!({"type":"clipboard-viewer","sharing":on}).to_string());
        assert_eq!(output.next().now_or_never().flatten(), Some(sharing(false)));
        assert!(!state.borrow().sharing.active());
        viewer.command(Command::ShareClipboard(true)).await.unwrap();
        assert_eq!(output.next().now_or_never().flatten(), Some(sharing(true)));
        assert!(state.borrow().sharing.active());
        viewer
            .message(json!({"type":"revoked","by":"Viewer"}))
            .await
            .unwrap();
        assert_eq!(output.next().now_or_never().flatten(), Some(sharing(false)));
        assert!(!state.borrow().sharing.active());
        assert_eq!(
            output.next().now_or_never().flatten(),
            Some(encodings(false))
        );
        assert_eq!(viewer.buttons, 0);
        assert!(matches!(state.borrow().access, Access::Denied(_)));
        viewer.command(Command::ShareClipboard(true)).await.unwrap();
        viewer
            .command(Command::Input(Input::Text("Hello".into())))
            .await
            .unwrap();
        assert!(output.next().now_or_never().is_none());
    }
}
