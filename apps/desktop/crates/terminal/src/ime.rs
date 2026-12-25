use std::ops::Range;

use gpui::{
    Bounds, ClipboardItem, Context, EntityInputHandler, Pixels, Point, UTF16Selection, Window,
};
use unicode_width::UnicodeWidthStr;

use crate::TerminalPane;

#[derive(Default, Clone)]
pub(super) struct Composition {
    pub text: String,
    pub selection: Range<usize>,
}

impl Composition {
    pub fn len(&self) -> usize {
        self.text.encode_utf16().count()
    }

    fn boundary(&self, offset: usize) -> (usize, usize) {
        utf16_boundary(&self.text, offset)
    }

    pub fn columns(&self, offset: usize) -> usize {
        self.text[..self.boundary(offset).0].width()
    }

    fn commit(&mut self, range: Option<Range<usize>>, text: &str) -> Option<String> {
        if !self.text.is_empty() && matches!(text.as_bytes(), [0..=0x1f]) {
            return None;
        }
        self.replace(range, text, None);
        let committed = std::mem::take(self).text;
        (!committed.is_empty()).then_some(committed)
    }

    fn replace(&mut self, range: Option<Range<usize>>, text: &str, selected: Option<Range<usize>>) {
        let range = range.unwrap_or(0..self.len());
        let (start, units) = self.boundary(range.start);
        let (end, _) = self.boundary(range.end);
        self.text.replace_range(start..end.max(start), text);
        let len = text.encode_utf16().count();
        let selection = selected.unwrap_or(len..len);
        self.selection = units + selection.start.min(len)..units + selection.end.min(len);
    }
}

fn utf16_boundary(text: &str, offset: usize) -> (usize, usize) {
    let mut units = 0;
    for (index, c) in text.char_indices() {
        if units >= offset {
            return (index, units);
        }
        units += c.len_utf16();
    }
    (text.len(), units)
}

impl crate::accessibility::NativeSelection {
    fn substring(&self, range: Range<usize>, actual: &mut Option<Range<usize>>) -> Option<String> {
        if range.start >= self.range.end || range.end <= self.range.start || range.is_empty() {
            return None;
        }
        let offset = self.range.start;
        let (start, from) = utf16_boundary(&self.text, range.start.saturating_sub(offset));
        let (end, to) = utf16_boundary(&self.text, range.end - offset);
        *actual = Some(offset + from..offset + to);
        Some(self.text[start..end].to_owned())
    }
}

impl EntityInputHandler for TerminalPane {
    fn accepts_text_input(&self, window: &mut Window, _: &mut Context<Self>) -> bool {
        self.writable() && self.focused(window)
    }

    fn text_for_range(
        &mut self,
        range: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        if self.ime.text.is_empty()
            && let Some(selection) = self.screen.as_ref().and_then(|s| s.native_selection())
        {
            return selection.substring(range, actual);
        }
        let (start, from) = self.ime.boundary(range.start);
        let (end, to) = self.ime.boundary(range.end);
        *actual = Some(from..to.max(from));
        Some(self.ime.text[start..end.max(start)].to_owned())
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        if self.ime.text.is_empty()
            && let Some(screen) = &self.screen
            && let Some(selection) = screen.native_selection()
        {
            return Some(UTF16Selection {
                range: selection.range.clone(),
                reversed: screen.selection_reversed,
            });
        }
        Some(UTF16Selection {
            range: self.ime.selection.clone(),
            reversed: false,
        })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        (!self.ime.text.is_empty()).then(|| 0..self.ime.len())
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.ime = Composition::default();
        window.notify_text_input_changed(&self.handle);
        cx.notify();
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.writable() || !self.focused(window) {
            return;
        }
        if let Some(prefix) = self.keyboard.flush_sequence() {
            self.input(prefix);
        }
        if let Some(committed) = self.ime.commit(range, text) {
            self.input(committed);
        }
        window.notify_text_input_changed(&self.handle);
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selection: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.writable() || !self.focused(window) {
            return;
        }
        if let Some(prefix) = self.keyboard.flush_sequence() {
            self.input(prefix);
        }
        self.ime.replace(range, text, selection);
        window.notify_text_input_changed(&self.handle);
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        range: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let screen = self.screen.as_ref()?;
        if self.ime.text.is_empty()
            && !range.is_empty()
            && let Some(selection) = screen.selection
        {
            let row = selection.start.line.0 + screen.offset as i32;
            if (0..screen.size.rows as i32).contains(&row) {
                return Some(
                    self.geometry
                        .rect(selection.start.column.0, row as usize, 1),
                );
            }
        }
        let p = self.geometry.cursor(screen);
        let offset = self.ime.columns(range.start);
        let width = self.ime.columns(range.end).saturating_sub(offset).max(1);
        Some(self.geometry.rect(p.x + offset, p.y, width))
    }

    fn character_index_for_point(
        &mut self,
        position: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        let cursor = self.geometry.cursor(self.screen.as_ref()?);
        let rect = self
            .geometry
            .rect(cursor.x, cursor.y, self.ime.text.width().max(1));
        if !rect.contains(&position) {
            return None;
        }
        let col = ((position.x - rect.left()) / self.geometry.width).floor() as usize;
        let mut units = 0;
        for c in self.ime.text.chars() {
            if self.ime.columns(units + c.len_utf16()) > col {
                break;
            }
            units += c.len_utf16();
        }
        Some(units)
    }

    fn paste(&mut self, item: ClipboardItem, window: &mut Window, cx: &mut Context<Self>) {
        self.paste_item(item, window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn composition_replaces_utf16_ranges_and_maps_the_caret_to_cell_width() {
        let mut ime = Composition::default();
        ime.replace(None, "a😀か", Some(3..4));
        assert_eq!(ime.len(), 4);
        assert_eq!(ime.columns(3), 3);
        assert_eq!(ime.boundary(2), (5, 3));
        ime.replace(Some(3..4), "漢字", Some(1..2));
        assert_eq!(ime.text, "a😀漢字");
        assert_eq!(ime.selection, 4..5);
        assert_eq!(ime.columns(4), 5);
        ime.replace(None, "完成", None);
        assert_eq!(ime.text, "完成");
        assert_eq!(ime.selection, 2..2);
    }

    #[test]
    fn ime_control_events_do_not_send_a_return_or_discard_the_composition() {
        let mut ime = Composition::default();
        ime.replace(None, "かな", Some(1..2));
        for control in ["\r", "\x1b", "\t", "\x08"] {
            assert_eq!(ime.commit(None, control), None);
            assert_eq!(ime.text, "かな");
        }
        assert_eq!(ime.commit(None, "仮名").as_deref(), Some("仮名"));
        assert_eq!(ime.commit(None, "\r").as_deref(), Some("\r"));
    }

    #[test]
    fn native_substring_queries_clip_to_the_selection_and_return_complete_utf16_scalars() {
        let selection = crate::accessibility::NativeSelection {
            text: "a😀b".into(),
            range: 7..11,
        };
        let mut actual = None;
        assert_eq!(selection.substring(0..7, &mut actual), None);
        assert_eq!(
            selection.substring(6..9, &mut actual).as_deref(),
            Some("a😀")
        );
        assert_eq!(actual, Some(7..10));
        assert_eq!(
            selection.substring(9..20, &mut actual).as_deref(),
            Some("b")
        );
        assert_eq!(actual, Some(10..11));
    }
}
