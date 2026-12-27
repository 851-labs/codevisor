use crate::desk::{Desk, panes::Content};
use gpui::{Context, Window, prelude::*};

pub(super) enum Toolbar {
    Browser(gpui::AnyElement),
    Thread(gpui::AnyElement, f32),
}

impl Desk {
    pub(super) fn present_panes(&self, window: &Window, cx: &mut Context<Self>) -> Option<Toolbar> {
        if self.archived() {
            return None;
        }
        let layout = self.layout()?;
        let mut ids = Vec::new();
        layout.active()?.leaves(&mut ids);
        let obscured = window.has_active_prompt()
            || self.modal_open()
            || self.panels.drawer.is_some()
            || self.context_menu.is_some()
            || (self.split_drop.is_some() && cx.has_active_drag());
        let thread = self.showing_bot_page().then(|| self.thread(cx)).flatten();
        let mut toolbar = None;
        for id in ids {
            let view = match self.views.get(id) {
                Some(Content::Browser(_, view)) => view,
                Some(Content::Chat(_, view)) => {
                    let header = view.update(cx, |chat, cx| {
                        chat.cover(obscured, cx);
                        chat.present_thread_header(thread.as_ref() == Some(view), cx)
                    });
                    if let Some((heading, height)) = header {
                        toolbar = Some(Toolbar::Thread(heading.into_any_element(), height));
                    }
                    continue;
                }
                Some(Content::File(_, view)) => {
                    view.update(cx, |file, cx| file.cover(obscured, cx));
                    continue;
                }
                _ => continue,
            };
            if layout.is_floating(id) {
                view.update(cx, |browser, cx| browser.use_floating_toolbar(obscured, cx));
                continue;
            }
            let insets = (id == layout.focus).then_some(desktop_browser::Titlebar {
                leading: if self.docked_sidebar() {
                    0.
                } else if cfg!(target_os = "macos") {
                    134.
                } else {
                    50.
                },
                trailing: if self.docked_inspector() { 8. } else { 52. }
                    + if self.docked_sidebar() { 0. } else { 35. },
            });
            if let Some(bar) = view.update(cx, |browser, cx| browser.present(insets, obscured, cx))
            {
                toolbar = Some(Toolbar::Browser(bar));
            }
        }
        toolbar
    }
}
