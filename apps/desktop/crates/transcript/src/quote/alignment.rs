use super::{Highlight, Quote, Reveal, TranscriptPane};
use gpui::{ListOffset, Pixels};
use gpui_component::text::RenderedText;
use std::ops::Range;

#[cfg(test)]
mod tests;

const VIEWPORT_FRACTION: f32 = 0.35;

impl Reveal {
    pub(crate) fn cached(quote: Quote) -> Self {
        Self {
            cached: true,
            pending: Some(quote),
            ..Self::default()
        }
    }

    pub fn awaiting(&self, id: &str) -> bool {
        self.parsing.as_deref() == Some(id)
    }

    pub fn highlight(&mut self, id: &str, text: &RenderedText) -> (Option<Range<usize>>, bool) {
        let Some((index, hit)) = self
            .highlights
            .iter()
            .enumerate()
            .find(|(_, hit)| hit.row == id)
        else {
            return (None, false);
        };
        if !hit.valid(text.as_str()) {
            return (None, false);
        }
        let scroll = index == 0 && std::mem::take(&mut self.scroll);
        (Some(hit.range.clone()), scroll)
    }
}

impl TranscriptPane {
    pub(super) fn show_quote(&mut self, item_ix: usize, highlights: Vec<Highlight>) {
        let viewport = self.list.viewport_bounds();
        self.list.pause_following_tail();
        if !self.list.bounds_for_item(item_ix).is_some_and(|bounds| {
            bounds.top() >= viewport.top() && bounds.bottom() <= viewport.bottom()
        }) {
            self.list.scroll_to(ListOffset {
                item_ix,
                offset_in_item: -(viewport.size.height * VIEWPORT_FRACTION),
            });
        }
        self.quote.scroll = !highlights.is_empty();
        self.quote.highlights = highlights;
    }

    pub(crate) fn correct_cached_quote(&mut self) -> bool {
        if !self.quote.cached || !self.list.is_following_tail() {
            return false;
        }
        let Some(first) = self.quote.highlights.first() else {
            return false;
        };
        let Some(item_ix) = self.rows.iter().position(|line| line.id() == first.row) else {
            return false;
        };
        let viewport = self.list.viewport_bounds();
        let bounds = self
            .list
            .bounds_for_item(item_ix)
            .map(|bounds| bounds.top()..bounds.bottom());
        if !self
            .quote
            .correct_position(viewport.top()..viewport.bottom(), bounds)
        {
            return false;
        }
        self.list.scroll_to(ListOffset {
            item_ix,
            offset_in_item: -(viewport.size.height * VIEWPORT_FRACTION),
        });
        self.quote.scroll = true;
        true
    }
}

impl Reveal {
    pub(crate) fn cancel_cached(&mut self) {
        if self.cached {
            *self = Self::default();
        }
    }

    fn correct_position(&mut self, viewport: Range<Pixels>, target: Option<Range<Pixels>>) -> bool {
        if viewport.is_empty()
            || target
                .is_some_and(|bounds| bounds.end > viewport.start && bounds.start < viewport.end)
        {
            return false;
        }
        std::mem::take(&mut self.cached)
    }
}
