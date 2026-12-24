use crate::{TranscriptPane, bot_thread, feed::Request};
use gpui::{Context, FollowMode, Window, px};

impl TranscriptPane {
    pub(crate) fn keyboard(
        &mut self,
        event: &gpui::KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.question_focused(window, cx) || self.plugin_focused(window, cx) {
            return;
        }
        let key = &event.keystroke;
        if self.media.viewer.is_some() {
            match key.key.as_str() {
                "escape" => self.close_preview(window, cx),
                "w" if key.modifiers.secondary(cx) => self.dismiss_viewer(window, cx),
                _ if self.marking_up() => return,
                _ if self.workspace_page().is_some_and(|page| {
                    key.modifiers.modified() || page.read(cx).state.editing
                }) =>
                {
                    return;
                }
                "c" if key.modifiers.secondary(cx) => {
                    self.copy_selection(&gpui_component::input::Copy, window, cx);
                    return;
                }
                "s" if key.modifiers.secondary(cx) && self.subagent.is_none() => {
                    self.save_preview(window, cx)
                }
                "left" if !key.modifiers.modified() => self.step_viewer(-1, window, cx),
                "right" if !key.modifiers.modified() => self.step_viewer(1, window, cx),
                _ => return,
            }
            cx.stop_propagation();
            return;
        }
        if key.key == "escape" {
            if !self.find_focused(window, cx)
                && (self.selection.extent.is_some()
                    || gpui_base::TextSelection::has_selection(window, cx))
            {
                self.clear_transcript_selection(window, cx);
            } else if self.search.open {
                self.close_search(window, cx);
            } else if self.bot_thread.is_reader() && !key.modifiers.modified() {
                cx.emit(bot_thread::Back);
            } else {
                return;
            }
            cx.stop_propagation();
            return;
        }
        if self.find_focused(window, cx) {
            return;
        }
        if key.modifiers == gpui::Modifiers::secondary_key(cx) {
            match key.key.as_str() {
                "a" => {
                    return self.select_transcript(&gpui_component::input::SelectAll, window, cx);
                }
                "c" => return self.copy_selection(&gpui_component::input::Copy, window, cx),
                "f" => self.find(window, cx),
                "l" if self.add_selection_to_chat(window, cx) => {}
                _ => return,
            }
            window.prevent_default();
            cx.stop_propagation();
            return;
        }
        if key.modifiers.control
            || key.modifiers.shift
            || key.modifiers.alt
            || key.modifiers.platform
        {
            return;
        }
        let page = (self.list.viewport_bounds().size.height - px(32.)).max(px(24.));
        match key.key.as_str() {
            "home" => self.list.scroll_to(gpui::ListOffset::default()),
            "end" => self.list.set_follow_mode(FollowMode::Tail),
            "pageup" => self.list.scroll_by(-page),
            "pagedown" => self.list.scroll_by(page),
            "up" => self.list.scroll_by(px(-24.)),
            "down" => self.list.scroll_by(px(24.)),
            _ => return,
        }
        if self.list.logical_scroll_top().item_ix == 0
            && let Some(cursor) = &self.visible_history().before
            && !self.list.is_following_tail()
        {
            self.load(Request::Older(cursor.clone()), cx);
        }
        cx.stop_propagation();
        cx.notify();
    }
}
