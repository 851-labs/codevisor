use super::Input;
use crate::ScreenPane;
use gpui::{
    Bounds, Context, EntityInputHandler, Pixels, Point, UTF16Selection, Window, point, px, size,
};
use std::ops::Range;

#[derive(Default)]
pub(crate) struct Composition {
    text: Vec<u16>,
    selection: Range<usize>,
}

impl Composition {
    pub fn active(&self) -> bool {
        !self.text.is_empty()
    }

    pub fn display(&self) -> String {
        String::from_utf16_lossy(&self.text)
    }

    fn boundary(&self, offset: usize) -> usize {
        let i = offset.min(self.text.len());
        if i != 0
            && self
                .text
                .get(i)
                .is_some_and(|c| (0xdc00..0xe000).contains(c))
        {
            i - 1
        } else {
            i
        }
    }

    fn range(&self, range: Range<usize>) -> Range<usize> {
        let start = self.boundary(range.start);
        start..self.boundary(range.end).max(start)
    }

    fn replace(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selection: Option<Range<usize>>,
    ) {
        let span = self.range(range.unwrap_or(0..self.text.len()));
        let base = span.start;
        let len = text.encode_utf16().count();
        self.text.splice(span, text.encode_utf16());
        let selected = selection.unwrap_or(len..len);
        self.selection = self.range(base + selected.start.min(len)..base + selected.end.min(len));
    }

    fn commit(&mut self, range: Option<Range<usize>>, text: &str) -> Vec<Input> {
        if self.active() && matches!(text.as_bytes(), [0..=31]) {
            return Vec::new();
        }
        self.replace(range, text, None);
        let composition = std::mem::take(self);
        text_events(&composition.display())
    }
}

pub(super) fn text_events(text: &str) -> Vec<Input> {
    let mut events = Vec::new();
    let mut start = 0;
    let mut units = 0;
    for (offset, ch) in text.char_indices() {
        if units + ch.len_utf16() > 1024 {
            events.push(Input::Text(text[start..offset].to_owned()));
            units = 0;
            start = offset;
        }
        units += ch.len_utf16();
    }
    if start != text.len() {
        events.push(Input::Text(text[start..].to_owned()));
    }
    events
}

impl ScreenPane {
    pub(crate) fn accepts_text(&self, window: &Window) -> bool {
        !self.simulator
            && self.accepts_input()
            && self.focus.is_focused(window)
            && window.is_window_active()
    }
}

impl EntityInputHandler for ScreenPane {
    fn accepts_text_input(&self, window: &mut Window, _: &mut Context<Self>) -> bool {
        self.accepts_text(window)
    }

    fn text_for_range(
        &mut self,
        range: Range<usize>,
        adjusted: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let range = self.composition.range(range);
        *adjusted = Some(range.clone());
        Some(String::from_utf16_lossy(&self.composition.text[range]))
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        w: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        self.accepts_text(w).then(|| UTF16Selection {
            range: self.composition.selection.clone(),
            reversed: false,
        })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.composition
            .active()
            .then_some(0..self.composition.text.len())
    }

    fn unmark_text(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.composition = Composition::default();
        w.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.accepts_text(w) {
            return;
        }
        for event in self
            .keyboard
            .sync(Default::default(), w.capslock().on, false)
        {
            self.input(event);
        }
        for event in self.composition.commit(range, text) {
            self.input(event);
        }
        w.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selection: Option<Range<usize>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.accepts_text(w) {
            return;
        }
        if !self.composition.active() {
            for held in self.keyboard.release(false) {
                self.input(held);
            }
        }
        self.composition.replace(range, text, selection);
        w.notify_text_input_changed(&self.focus);
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        _: Range<usize>,
        area: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let anchor = area.origin
            + point(
                area.size.width * self.pointer.x,
                area.size.height * self.pointer.y,
            );
        Some(Bounds::new(anchor, size(px(1.), px(18.))))
    }

    fn character_index_for_point(
        &mut self,
        _: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preedit_stays_local_and_replaces_only_the_committed_utf16_selection() {
        let mut composition = Composition::default();
        composition.replace(None, "🦐かな", Some(2..4));
        assert_eq!(composition.range(1..4), 0..4);
        assert!(composition.commit(None, "\r").is_empty());
        assert!(composition.active());
        assert_eq!(
            composition.commit(Some(2..4), "仮名"),
            vec![Input::Text("🦐仮名".into())]
        );
        assert!(!composition.active());
        assert!(composition.commit(None, "").is_empty());
    }

    #[test]
    fn commits_respect_the_host_limit_without_splitting_surrogate_pairs() {
        let text = format!("{}🦐{}", "a".repeat(1023), "b".repeat(1022));
        let events = text_events(&text);
        assert_eq!(events.len(), 2);
        let parts: Vec<_> = events
            .iter()
            .map(|event| {
                let Input::Text(chunk) = event else { panic!() };
                assert!(chunk.encode_utf16().count() <= 1024);
                chunk.as_str()
            })
            .collect();
        assert_eq!(parts.concat(), text);
    }
}
