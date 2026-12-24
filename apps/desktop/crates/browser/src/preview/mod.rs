mod connection;
mod frames;
mod menu;
mod protocol;
mod view;

use crate::pip::{Dismissal, Placement, Session};
use desktop_core::{Client, background};
use gpui::{App, Context, EventEmitter, Task};
pub use protocol::PreviewTool;
use protocol::{Preview, Settings};
use std::sync::Arc;
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrowserPreviewEvent {
    Visible(bool),
    Dismissed,
    LastTool(PreviewTool),
}

pub struct BrowserPreview {
    placement: Placement,
    dismissal: Dismissal,
    preview: Preview,
    settings: Settings,
    request: watch::Sender<Settings>,
    _connection: Task<()>,
}

impl EventEmitter<BrowserPreviewEvent> for BrowserPreview {}

impl BrowserPreview {
    pub fn new(client: Client, session: Uuid, cx: &mut Context<Self>) -> Self {
        let (placement, dismissal, mut dismissed) =
            Session::for_chat(client.connection_id(), session, cx).preview();
        let settings = Settings::initial(*dismissed.borrow_and_update());
        let (request, options) = watch::channel(settings);
        let (updates, mut receiver) = watch::channel(Preview::default());
        let connection = cx.spawn(async move |weak, cx| {
            let run = background(connection::run(client, session, options, updates));
            let receive = async {
                loop {
                    let result = tokio::select! {
                        biased;
                        changed = dismissed.changed() => {
                            if changed.is_err() {
                                let _ = weak.update(cx, |view, cx| view.replace(Preview::default(), cx));
                                return;
                            }
                            let value = *dismissed.borrow_and_update();
                            weak.update(cx, |view, cx| view.set_dismissed(value, cx))
                        }
                        changed = receiver.changed() => {
                            if changed.is_err() { return; }
                            let next = receiver.borrow_and_update().clone();
                            weak.update(cx, |view, cx| view.replace(next, cx))
                        }
                    };
                    if result.is_err() { return; }
                }
            };
            tokio::select! {
                biased;
                _ = receive => {}
                _ = run => {}
            }
        });
        cx.on_release(|preview, cx| preview.drop_frame(cx)).detach();
        Self {
            placement,
            dismissal,
            preview: Preview::default(),
            settings,
            request,
            _connection: connection,
        }
    }

    pub fn is_visible(&self) -> bool {
        self.settings.watching(&self.preview) && self.preview.frame.is_some()
    }

    pub fn set_paused(&mut self, paused: bool, cx: &mut Context<Self>) {
        if self.settings.paused != paused {
            self.configure(
                Settings {
                    paused,
                    reload: self.settings.reload.wrapping_add(1),
                    ..self.settings
                },
                cx,
            );
        }
    }

    fn close(&mut self, cx: &mut Context<Self>) {
        if self.is_visible() {
            cx.emit(BrowserPreviewEvent::Dismissed);
            self.dismiss(cx);
        }
    }

    pub fn dismiss(&mut self, cx: &mut Context<Self>) {
        if self.preview.active && self.settings.dismissed.is_none() {
            self.dismissal.set(true);
            self.set_dismissed(true, cx);
        }
    }

    fn set_dismissed(&mut self, dismissed: bool, cx: &mut Context<Self>) {
        let dismissed = dismissed.then_some(self.preview.stream);
        if self.settings.dismissed == dismissed {
            return;
        }
        self.configure(
            Settings {
                dismissed,
                ..self.settings
            },
            cx,
        );
    }

    pub fn reload(&mut self, cx: &mut Context<Self>) {
        if !self.is_visible() {
            return;
        }
        self.configure(
            Settings {
                reload: self.settings.reload.wrapping_add(1),
                ..self.settings
            },
            cx,
        );
    }

    fn configure(&mut self, next: Settings, cx: &mut Context<Self>) {
        let visible = self.is_visible();
        self.settings = next;
        self.request.send_replace(next);
        self.drop_frame(cx);
        self.visibility_changed(visible, cx);
        cx.notify();
    }

    fn replace(&mut self, mut next: Preview, cx: &mut Context<Self>) {
        let visible = self.is_visible();
        if self.settings.resume_after(&next) {
            self.dismissal.set(false);
            self.request.send_replace(self.settings);
        }
        if let Some(tool) = next.tool
            && self.preview.tool != Some(tool)
        {
            cx.emit(BrowserPreviewEvent::LastTool(tool));
        }
        if !self.settings.watching(&next) || self.settings.reload != next.reload {
            next.frame = None;
        }
        if let Some(previous) = &self.preview.frame
            && next
                .frame
                .as_ref()
                .is_none_or(|frame| !Arc::ptr_eq(frame, previous))
        {
            self.drop_frame(cx);
        }
        self.preview = next;
        self.visibility_changed(visible, cx);
        cx.notify();
    }

    fn visibility_changed(&mut self, previous: bool, cx: &mut Context<Self>) {
        let visible = self.is_visible();
        if !visible {
            self.placement.cancel_drag();
        }
        if previous != visible {
            cx.emit(BrowserPreviewEvent::Visible(visible));
        }
    }

    fn drop_frame(&mut self, cx: &mut App) {
        if let Some(image) = self.preview.frame.take() {
            cx.drop_image(image, None);
        }
    }
}

#[cfg(test)]
mod tests;
