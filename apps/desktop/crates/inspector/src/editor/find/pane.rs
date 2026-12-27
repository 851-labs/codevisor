use super::*;
use gpui_component::WindowExt;

impl Settings {
    pub(super) fn show(
        &mut self,
        replace: bool,
        text: &Rope,
        selection: Range<usize>,
    ) -> Option<String> {
        if self.open {
            self.replace |= replace;
            return None;
        }
        self.open = true;
        self.replace = replace;
        if selection.is_empty()
            || text.offset_to_point(selection.start).row != text.offset_to_point(selection.end).row
        {
            return None;
        }
        let selected = text.slice(selection).to_string();
        (!selected.contains(['\r', '\n'])).then_some(selected)
    }

    pub(super) fn replacing(&self, editable: bool) -> bool {
        self.open && self.replace && editable
    }
}

impl Source {
    pub(in crate::editor) fn pane_find(&self, cx: &App) -> Option<SavedFind> {
        self.search.as_ref().map(|search| SavedFind {
            query: search.query.read(cx).value(),
            replacement: search.replacement.read(cx).value(),
            settings: search.settings,
        })
    }

    pub(in crate::editor) fn restore_find(
        &mut self,
        saved: SavedFind,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let open = saved.settings.open;
        self.search = Some(Find::new(saved, &self.editor, window, cx));
        if open {
            self.bind_find(cx);
        }
    }

    pub(super) fn bind_find(&mut self, cx: &mut Context<Self>) {
        self.editor.update(cx, |editor, cx| {
            editor.set_selection_focus(Some(self.focus.clone()), cx)
        });
        self.refresh_find(cx);
    }

    pub(super) fn can_open_find(&self, window: &mut Window, cx: &mut App) -> bool {
        self.can_find(cx)
            && self.current_page(cx)
            && !window.has_active_prompt()
            && !window.has_active_dialog(cx)
            && !self.editor.read(cx).is_composing()
            && !(self.show_line && self.line.read(cx).is_composing())
            && self.search.as_ref().is_none_or(|search| !search.busy(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::{Rope, Settings};

    #[test]
    fn repeating_find_with_a_new_selection_keeps_replace_open_and_skips_seeding() {
        let text = Rope::from("pearl shell");
        let mut bar = Settings::default();
        assert_eq!(bar.show(true, &text, 0..5).as_deref(), Some("pearl"));
        assert_eq!(bar.show(false, &text, 6..11), None);
        assert!(bar.replacing(true));
    }

    #[test]
    fn requesting_replace_expands_an_open_find_without_reseeding_it() {
        let text = Rope::from("pearl\r\nshell");
        let mut bar = Settings::default();
        assert_eq!(bar.show(false, &text, 0..text.len()), None);
        assert!(!bar.replacing(true));
        assert_eq!(bar.show(true, &text, 7..12), None);
        assert!(bar.replacing(true));
    }
}
