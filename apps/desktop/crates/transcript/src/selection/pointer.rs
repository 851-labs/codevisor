use super::{Excerpt, Extent, Selection, Target};
use crate::{TranscriptPane, rows::Kind};
use gpui::{Context, Pixels, Point, Window};
use gpui_base::TextSelection;
use gpui_component::text::{CaretAffinity, RenderedText, TextViewState};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

#[cfg(test)]
mod tests;

#[derive(Debug, PartialEq)]
enum Choice {
    Selection,
    Message,
    Word(Range<usize>),
    Empty,
}

fn resolve(text: &str, at: usize, selected: Option<Range<usize>>, bubble: bool) -> Choice {
    if selected.is_some_and(|range| !range.is_empty() && range.start <= at && at <= range.end) {
        return Choice::Selection;
    }
    if bubble {
        return Choice::Message;
    }
    let Some((start, word)) = text
        .split_word_bound_indices()
        .find(|(start, word)| at < start + word.len())
    else {
        return Choice::Empty;
    };
    if word.trim().is_empty() {
        return Choice::Empty;
    }
    Choice::Word(start..start + word.len())
}

fn glyph(state: &TextViewState, rendered: &RenderedText, point: Point<Pixels>) -> Option<usize> {
    let hit = state.source_offset_for_point(point)?;
    if hit.atom().is_some() {
        return None;
    }
    let caret = state.bounds_for_source_offset(hit.offset(), hit.affinity())?;
    if point.y < caret.top() || point.y >= caret.bottom() {
        return None;
    }
    let side = if point.x < caret.left() {
        CaretAffinity::Upstream
    } else {
        CaretAffinity::Downstream
    };
    if side != hit.affinity() {
        let adjacent = state.bounds_for_source_offset(hit.offset(), side)?;
        if point.y < adjacent.top() || point.y >= adjacent.bottom() {
            return None;
        }
    }
    if side == CaretAffinity::Upstream {
        let end = rendered.range_for_source(0..hit.offset())?.end;
        let (start, _) = rendered.as_str()[..end].char_indices().next_back()?;
        Some(start)
    } else {
        let range = rendered.range_for_source(hit.offset()..rendered.source().len())?;
        Some(range.start)
    }
}

impl TranscriptPane {
    pub(crate) fn pointer_target(
        &mut self,
        index: usize,
        point: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Target> {
        let row = self.rows.get(index)?.message()?;
        let bubble = row.kind == Kind::User || row.turn.bubble.is_some();
        let state = self.documents.get(&row.id, cx)?;
        let rendered = state.rendered_text();
        let Some(at) = glyph(state, &rendered, point) else {
            return bubble.then(|| Target::Message(Excerpt::message(row)));
        };
        let selected = match &self.selection.extent {
            Some(extent) => extent.range(index),
            None => state
                .selected_source_range()
                .and_then(|range| rendered.range_for_source(range)),
        };
        match resolve(rendered.as_str(), at, selected, bubble) {
            Choice::Selection => self.selected_target(window, cx),
            Choice::Message => Some(Target::Message(Excerpt::message(row))),
            Choice::Empty => None,
            Choice::Word(range) => {
                let extent = Extent::within(index, &row.id, range, rendered.as_str());
                TextSelection::clear(window, cx);
                window.focus(&self.focus, cx);
                self.selection = Selection {
                    extent: Some(extent.clone()),
                    ..Selection::default()
                };
                cx.notify();
                Some(Target::Rows(extent))
            }
        }
    }
}
