use super::{Content, Desk, Pane};
use crate::desk::secondary::{Body, Lease};
use gpui::{App, Context, Entity, Window};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Windows(HashMap<String, Entity<Lease>>);

impl Windows {
    pub(super) fn retain(&mut self, views: &HashMap<String, Content>) {
        self.0
            .retain(|id, _| matches!(views.get(id), Some(Content::Browser(_, _))));
    }

    pub(super) fn return_visible(
        &mut self,
        visible: &[Pane],
        views: &HashMap<String, Content>,
        window: &mut Window,
        cx: &mut App,
    ) {
        for pane in visible {
            if let Some(_lease) = self.0.remove(&pane.id)
                && let Some(Content::Browser(_, view)) = views.get(&pane.id)
            {
                view.update(cx, |browser, cx| browser.move_to_window(window, cx));
            }
        }
    }

    pub(super) fn set_title(&self, id: &str, title: &str, cx: &mut App) {
        if let Some(handle) = self.0.get(id).and_then(|slot| slot.read(cx).handle()) {
            let title = title.to_owned();
            cx.defer(move |cx| {
                let _ = handle.update(cx, |_, window, _| window.set_window_title(&title));
            });
        }
    }
}

impl Desk {
    pub(in crate::desk) fn show_browser_window(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(Content::Browser(_, view)) = self.views.get(id) else {
            return;
        };
        let view = view.clone();
        let key = id.to_owned();
        let lease = Lease::open(
            "Browser".into(),
            (990., 700.),
            window,
            cx,
            move |window, cx| {
                view.update(cx, |pane, cx| {
                    pane.move_to_window(window, cx);
                    pane.use_inline_toolbar(false, cx);
                    pane.focus(window, cx);
                });
                cx.observe(&view, |_, _, cx| cx.notify()).detach();
                Body::Browser(view)
            },
            move |desk, closed, window, cx| {
                desk.browser_tabs.windows.0.remove(&key);
                if closed {
                    desk.close_browser(&key, window, cx);
                } else {
                    desk.notice = Some(
                        "Couldn’t open a new window. The page is available in the workspace."
                            .into(),
                    );
                    cx.notify();
                }
            },
        );
        self.browser_tabs.windows.0.insert(id.into(), lease);
        self.save(cx);
        cx.notify();
    }
}
