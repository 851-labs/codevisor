mod changes;
mod watch;
pub(crate) use watch::SharedClipboard;

use crate::{
    ScreenPane,
    clipboard::{ClipboardAction, LIMIT, Sharing},
    session::{Command, Snapshot},
    view::{item, menu_button},
};
use desktop_ui::{clipboard::ClipboardObserver, icon, muted};
use gpui::{prelude::*, *};
use gpui_component::{Selectable, button::Button};
use gpui_kit_assets::IconName as Icon;
use std::sync::Arc;

impl ScreenPane {
    pub(super) fn clipboard_button(&self, cx: &mut Context<Self>) -> Button {
        if let Some(share) = &self.shared_clipboard {
            let (symbol, label) = if share.connected() {
                (Icon::Check, "Shared clipboard is on")
            } else {
                (Icon::Pause, "Shared clipboard is paused")
            };
            return menu_button(cx, "Clipboard", Icon::Clipboard)
                .selected(true)
                .child(icon(symbol, 12.))
                .tooltip(label);
        }
        let receiving = self.clipboard_access() && self.view.sharing.active();
        menu_button(cx, "Clipboard", Icon::Clipboard)
            .selected(receiving)
            .when(
                receiving && self.view.sharing.latest().is_some(),
                |button| {
                    button
                        .child(icon(Icon::Check, 12.))
                        .tooltip("Remote clipboard text available")
                },
            )
    }

    pub(super) fn clipboard_menu(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        if let Some(share) = &self.shared_clipboard {
            let message = if share.connected() {
                "New plain text is shared both ways while you control this desktop."
            } else {
                "Sharing is paused. Take control to resume."
            };
            return vec![
                item(cx, "Stop Sharing Clipboard", |pane, _, _| {
                    pane.stop_sharing()
                }),
                hint(message, cx),
            ];
        }
        if !self.clipboard_access() {
            return vec![hint("Request control to use the clipboard.", cx)];
        }
        let sharing = &self.view.sharing;
        if matches!(sharing, Sharing::Unavailable) {
            return vec![hint(
                "The clipboard channel closed. Reconnect to try again.",
                cx,
            )];
        }
        let request = self.view.request;
        let mut items = Vec::new();
        if self.can_link() && ClipboardObserver::supported(window) {
            items.push(item(cx, "Use Shared Clipboard…", move |pane, _, _| {
                if pane.can_link() && pane.view.request == request {
                    pane.menu = Some("Share Clipboard");
                }
            }));
        }
        if sharing.available() && (!self.view.clipboard_busy || sharing.active()) {
            items.push(self.sharing_toggle(cx));
            items.push(hint("Receive plain text while you control this desktop. Choose Copy to update your clipboard.", cx));
        }
        if self.view.clipboard_busy {
            items.push(hint("Transferring clipboard…", cx));
        } else if sharing.active() {
            items.push(self.shared_copy(cx));
        } else {
            items.push(item(cx, "Send Clipboard", move |pane, _, cx| {
                if pane.view.request == request {
                    pane.send_clipboard(cx)
                }
            }));
            items.push(item(cx, "Get Clipboard", move |pane, _, _| {
                if pane.manual_clipboard() && pane.view.request == request {
                    pane.send(Command::Clipboard(ClipboardAction::Get));
                }
            }));
        }
        items
    }

    fn can_link(&self) -> bool {
        self.shared_clipboard.is_none() && self.manual_clipboard() && self.view.sharing.available()
    }

    pub(super) fn review_clipboard(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let request = self.view.request;
        vec![
            div()
                .px_2()
                .pt_1()
                .child("Share clipboard text both ways?")
                .into_any_element(),
            hint(
                "New plain text up to 64 KiB copied on either machine replaces the other clipboard.",
                cx,
            ),
            hint(
                "Sharing pauses when you leave. When you take control again, text copied in other apps can be sent to this desktop. Avoid copying passwords or other secrets.",
                cx,
            ),
            item(cx, "Cancel", |_, _, _| {}),
            item(cx, "Start Sharing", move |pane, w, cx| {
                if pane.view.request == request {
                    pane.start_sharing(w, cx)
                }
            }),
        ]
    }

    fn sharing_toggle(&self, cx: &mut Context<Self>) -> AnyElement {
        let enabled = self.view.sharing.active();
        let label = if enabled {
            "✓ Receive Remote Clipboard"
        } else {
            "Receive Remote Clipboard"
        };
        let request = self.view.request;
        item(cx, label, move |pane, _, _| {
            if pane.shared_clipboard.is_none()
                && pane.clipboard_access()
                && pane.view.request == request
                && pane.view.sharing.available()
                && pane.view.sharing.active() == enabled
            {
                pane.send(Command::ShareClipboard(
                    request
                        .filter(|_| !enabled)
                        .map(crate::clipboard::Mode::Receive),
                ));
            }
        })
    }

    fn shared_copy(&self, cx: &mut Context<Self>) -> AnyElement {
        let Some(text) = self.view.sharing.latest() else {
            return hint("Waiting for a remote copy…", cx);
        };
        let expected = Arc::downgrade(text);
        item(cx, "Copy Remote Text", move |pane, _, cx| {
            if pane.clipboard_access()
                && let Some(text) = pane.view.sharing.latest()
                && expected.ptr_eq(&Arc::downgrade(text))
            {
                cx.write_to_clipboard(ClipboardItem::new_string(text.as_ref().clone()));
            }
        })
    }

    pub(crate) fn receive_clipboard(&self, next: &Snapshot, cx: &mut App) {
        if self.clipboard_access()
            && next.may_use_clipboard()
            && next.sharing.manual()
            && next.request == self.view.request
            && next.connected_at == self.view.connected_at
            && next.selected == self.view.selected
            && let Some(text) = &next.clipboard
            && self
                .view
                .clipboard
                .as_ref()
                .is_none_or(|old| !Arc::ptr_eq(old, text))
        {
            cx.write_to_clipboard(ClipboardItem::new_string(text.as_ref().clone()));
        }
    }

    fn clipboard_access(&self) -> bool {
        self.visible
            && !self.simulator
            && self.control
            && self.capture.granted
            && !self.switching_display()
            && self.view.may_use_clipboard()
    }

    fn manual_clipboard(&self) -> bool {
        self.shared_clipboard.is_none()
            && self.clipboard_access()
            && !self.view.clipboard_busy
            && self.view.sharing.manual()
    }

    fn send_clipboard(&self, cx: &mut Context<Self>) {
        if !self.manual_clipboard() {
            return;
        }
        let request = self.view.request;
        let read = cx.read_from_clipboard_async();
        cx.spawn(async move |weak, cx| {
            let text = read.await.ok().flatten().and_then(plain_text);
            let _ = weak.update(cx, |pane, cx| {
                if !pane.manual_clipboard() || pane.view.request != request {
                    return;
                }
                if let Some(text) = text {
                    pane.send(Command::Clipboard(ClipboardAction::Send(text)));
                } else {
                    pane.alert = Some("Choose plain text of 64 KiB or less.".into());
                    cx.notify();
                }
            });
        })
        .detach();
    }
}

fn hint(message: &'static str, cx: &App) -> AnyElement {
    muted(message, cx).px_2().py_1().into_any_element()
}

fn plain_text(clip: ClipboardItem) -> Option<String> {
    if !clip
        .entries()
        .iter()
        .all(|entry| matches!(entry, ClipboardEntry::String(_)))
    {
        return None;
    }
    clip.text().filter(|text| text.len() <= LIMIT)
}
