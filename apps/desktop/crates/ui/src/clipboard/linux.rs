use super::{App, Task, Weak, Window};
use futures::{
    channel::oneshot,
    future::{self, Either},
};
use gtk::{
    Clipboard,
    gdk::{Atom, SELECTION_CLIPBOARD},
    glib::SignalHandlerId,
    prelude::*,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{cell::Cell, rc::Rc, time::Duration};

pub(super) struct System {
    board: Clipboard,
    revision: Rc<Cell<u64>>,
    owner_change: Option<SignalHandlerId>,
    allowed: Rc<Vec<Atom>>,
    _events: Rc<Task<()>>,
}

impl Drop for System {
    fn drop(&mut self) {
        if let Some(id) = self.owner_change.take() {
            self.board.disconnect(id);
        }
    }
}

impl System {
    pub fn supported(window: &Window) -> bool {
        matches!(
            HasWindowHandle::window_handle(window).map(|handle| handle.as_raw()),
            Ok(RawWindowHandle::Xcb(_) | RawWindowHandle::Xlib(_))
        )
    }

    pub fn new(cx: &mut App) -> Option<Self> {
        let events = crate::x11::pump(cx).ok()?;
        let board = Clipboard::get(&SELECTION_CLIPBOARD);
        let display = board.display()?;
        if !display.supports_selection_notification()
            || !display.request_selection_notification(&SELECTION_CLIPBOARD)
        {
            return None;
        }
        let revision = Rc::new(Cell::new(0u64));
        let changed = revision.clone();
        let owner_change =
            board.connect_owner_change(move |_, _| changed.set(changed.get().wrapping_add(1)));
        let allowed = [
            "UTF8_STRING",
            "STRING",
            "TEXT",
            "COMPOUND_TEXT",
            "text/plain",
            "text/plain;charset=UTF-8",
            "text/plain;charset=utf-8",
            "TARGETS",
            "MULTIPLE",
            "TIMESTAMP",
            "SAVE_TARGETS",
            "text/html",
            "text/html;charset=utf-8",
            "text/rtf",
        ]
        .into_iter()
        .map(Atom::intern)
        .collect();
        Some(Self {
            board,
            revision,
            owner_change: Some(owner_change),
            allowed: Rc::new(allowed),
            _events: events,
        })
    }

    pub fn version(&self) -> Option<u64> {
        Some(self.revision.get())
    }

    pub fn read(
        &self,
        version: u64,
        permission: Weak<()>,
        limit: usize,
        cx: &mut App,
    ) -> Task<Option<String>> {
        let (send, receive) = oneshot::channel();
        let revision = self.revision.clone();
        let allowed = self.allowed.clone();
        self.board
            .request_contents(&Atom::intern("TARGETS"), move |clipboard, data| {
                if permission.strong_count() == 0
                    || revision.get() != version
                    || !(1..=512).contains(&data.length())
                {
                    return;
                }
                let Some(targets) = data.targets() else {
                    return;
                };
                if !targets.iter().all(|atom| allowed.contains(atom)) {
                    return;
                }
                let Some(target) = allowed[..7]
                    .iter()
                    .find(|candidate| targets.contains(candidate))
                else {
                    return;
                };
                clipboard.request_contents(target, move |_, item| {
                    if permission.strong_count() == 0
                        || revision.get() != version
                        || item.length() <= 0
                        || item.length() as usize > limit
                    {
                        return;
                    }
                    if let Some(text) = item.text().filter(|s| s.len() <= limit) {
                        let _ = send.send(text.to_string());
                    }
                });
            });
        cx.spawn(async move |cx| {
            let deadline = cx.background_executor().timer(Duration::from_secs(2));
            match future::select(receive, deadline).await {
                Either::Left((Ok(text), _)) => Some(text),
                _ => None,
            }
        })
    }
}
