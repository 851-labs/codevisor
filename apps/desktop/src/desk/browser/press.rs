#[cfg(test)]
mod tests;

use super::{Desk, Tabs};
use crate::layout::Layout;
use gpui::{Context, Window, WindowId};
use std::time::Instant;

#[derive(Default)]
pub(super) struct Presses(Option<Instant>);

impl Presses {
    fn selected(&mut self, at: Instant) {
        self.0 = Some(at);
    }

    fn accept(&mut self, id: &str, layout: &Layout, at: Instant) -> bool {
        if self.0.is_some_and(|last| at <= last)
            || !layout.active().is_some_and(|tree| tree.contains(id))
        {
            return false;
        }
        self.selected(at);
        layout.focus != id
    }
}

impl Tabs {
    pub(in crate::desk) fn selected(&mut self) {
        self.presses.selected(Instant::now());
    }
}

impl Desk {
    pub(super) fn page_pressed(
        &mut self,
        id: &str,
        host: WindowId,
        at: Instant,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if host != window.window_handle().window_id() || !self.accepts_pane_input(id, window, cx) {
            return;
        }
        let Some(workspace) = self.state.selected.as_ref() else {
            return;
        };
        let Some(layout) = self.state.layouts.get_mut(workspace) else {
            return;
        };
        if self.browser_tabs.presses.accept(id, layout, at) {
            layout.select(id);
            self.activated_content(window, cx);
        }
    }
}
