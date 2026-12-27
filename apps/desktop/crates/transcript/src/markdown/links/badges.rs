use super::{Links, label_lines};
use crate::render::MessageStyle;
use gpui::{Entity, Hsla, IntoElement, Styled, canvas, fill};
use gpui_component::{
    ActiveTheme,
    text::{RangeHighlight, TextViewState},
};
use std::{ops::Range, sync::Arc};

impl Links {
    pub(in crate::markdown) fn mark_badges(
        &mut self,
        style: MessageStyle,
        highlights: &[RangeHighlight],
    ) {
        if !style.is_user() || self.labels.highlights.is_empty() {
            return;
        }
        self.marks = badge_marks(&self.labels.highlights, highlights);
    }

    pub(in crate::markdown) fn badges(
        &self,
        style: MessageStyle,
        state: &Entity<TextViewState>,
    ) -> Option<impl IntoElement + use<>> {
        let user = style.is_user();
        if !user || !self.labels.entries.iter().any(|label| label.quote(user)) {
            return None;
        }
        let state = state.clone();
        let labels = self.labels.entries.clone();
        let marks = self.marks.clone();
        Some(
            canvas(
                |_, _, _| (),
                move |_, _, window, cx| {
                    let view = state.read(cx);
                    let selected = view.selected_source_range();
                    if selected.is_none() && marks.is_empty() {
                        return;
                    }
                    for (i, label) in labels.iter().enumerate() {
                        if !label.quote(user) {
                            continue;
                        }
                        let mut tint = if selected
                            .as_ref()
                            .is_some_and(|s| intersects(s, &label.source))
                        {
                            style.selection(cx.theme())
                        } else if let Some(Some(tint)) = marks.get(i) {
                            *tint
                        } else {
                            continue;
                        };
                        tint.a = tint.a.min(0.55);
                        for bounds in label_lines(view, &label.source) {
                            window.paint_quad(
                                fill(bounds, tint).corner_radii(bounds.size.height * 0.3),
                            );
                        }
                    }
                },
            )
            .absolute()
            .inset_0(),
        )
    }
}

fn intersects(a: &Range<usize>, b: &Range<usize>) -> bool {
    !a.is_empty() && !b.is_empty() && a.start < b.end && b.start < a.end
}

fn badge_marks(labels: &[Range<usize>], highlights: &[RangeHighlight]) -> Arc<[Option<Hsla>]> {
    let mut marks = Vec::new();
    for highlight in highlights {
        let ink = highlight.background();
        let range = highlight.range();
        if ink.a == 0. || range.is_empty() {
            continue;
        }
        let start = labels.partition_point(|label| label.end <= range.start);
        for (index, label) in labels.iter().enumerate().skip(start) {
            if label.start >= range.end {
                break;
            }
            if intersects(label, &range) {
                if marks.is_empty() {
                    marks.resize(labels.len(), None);
                }
                marks[index] = Some(ink);
            }
        }
    }
    marks.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_follow_the_selected_badge_even_when_the_text_repeats() {
        let labels = [0..7, 9..16, 17..24];
        let ink = gpui::black().opacity(0.3);
        let selection = gpui::white().opacity(0.24);
        let hits = [
            RangeHighlight::new(0..7, gpui::transparent_black()),
            RangeHighlight::new(7..9, ink),
            RangeHighlight::new(15..16, ink),
            RangeHighlight::new(17..17, ink),
        ];
        assert!(badge_marks(&labels, &hits[..2]).is_empty());
        assert_eq!(&*badge_marks(&labels, &hits), &[None, Some(ink), None]);
        let mut full = hits.to_vec();
        full.push(RangeHighlight::new(9..24, selection));
        assert_eq!(
            &*badge_marks(&labels, &full),
            &[None, Some(selection), Some(selection)]
        );
    }
}
