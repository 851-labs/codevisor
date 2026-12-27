use super::{EditorState, Source};
use gpui::{App, Bounds, Entity, FocusHandle, Focusable, Pixels, Window, px};
use std::ops::Range;

pub(super) struct MatchTarget {
    editor: Entity<EditorState>,
    selection: Range<usize>,
    width: Option<Pixels>,
    query: FocusHandle,
    replacement: FocusHandle,
}

impl Source {
    pub(super) fn match_to_follow(&mut self, cx: &App) -> Option<MatchTarget> {
        let requested = self.search.as_mut()?.reveal.take();
        let search = self.active_find(cx)?;
        let state = self.editor.read(cx);
        let selection = state.selected_range();
        if self.wrap || selection.is_empty() || search.busy(cx) || state.is_composing() {
            return None;
        }
        search.matches.as_ref()?.position(&selection)?;
        let area = state.input_bounds();
        let width = if requested.as_ref() == Some(&selection) {
            None
        } else {
            let bounds = state.range_to_bounds(&selection)?;
            if bounds.right() > area.right() || !area.intersects(&bounds) {
                return None;
            }
            Some(area.size.width)
        };
        Some(MatchTarget {
            editor: self.editor.clone(),
            selection,
            width,
            query: search.query.focus_handle(cx),
            replacement: search.replacement.focus_handle(cx),
        })
    }
}

impl MatchTarget {
    pub(super) fn reveal(&self, window: &mut Window, cx: &mut App) {
        if !self.query.is_focused(window) && !self.replacement.is_focused(window) {
            return;
        }
        let state = self.editor.read(cx);
        let Some(view) = state.prepaint_caret_geometry() else {
            return;
        };
        if state.selected_range() != self.selection || state.cursor() != self.selection.end {
            return;
        }
        let viewport = view.input_bounds();
        let caret = view.cursor_bounds();
        let mut offset = view.scroll_offset();
        let Some(dx) = reveal_end(self.width, viewport, caret) else {
            return;
        };
        offset.x -= dx;
        self.editor
            .update(cx, |editor, cx| editor.set_scroll_offset(offset, cx));
        window.request_animation_frame();
    }
}

fn reveal_end(
    previous_width: Option<Pixels>,
    viewport: Bounds<Pixels>,
    caret: Bounds<Pixels>,
) -> Option<Pixels> {
    if previous_width.is_some_and(|width| viewport.size.width >= width)
        || viewport.is_empty()
        || caret.bottom() <= viewport.top()
        || caret.top() >= viewport.bottom()
    {
        return None;
    }
    let gap = (viewport.size.width / 2.).min(px(10.));
    let overflow = caret.left() - viewport.right() + gap;
    (overflow > px(0.)).then_some(overflow)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
    }

    #[test]
    fn narrowing_a_file_keeps_the_end_of_a_match_clear_of_the_right_edge() {
        let viewport = rect(270., 44., 420., 300.);
        assert_eq!(
            reveal_end(Some(px(800.)), viewport, rect(688., 74., 1., 16.)),
            Some(px(8.))
        );
        assert_eq!(
            reveal_end(Some(px(800.)), viewport, rect(772., 74., 1., 16.)),
            Some(px(92.))
        );
        assert_eq!(
            reveal_end(Some(px(800.)), viewport, rect(680., 74., 1., 16.)),
            None
        );
    }

    #[test]
    fn explicit_navigation_reveals_the_same_edge_without_a_resize() {
        let viewport = rect(5., 112., 404., 192.);
        assert_eq!(
            reveal_end(None, viewport, rect(415., 145., 1., 14.)),
            Some(px(16.))
        );
        assert_eq!(reveal_end(None, viewport, rect(399., 145., 1., 14.)), None);
    }

    #[test]
    fn wider_or_unchanged_views_and_offscreen_rows_leave_manual_scrolling_alone() {
        let viewport = rect(270., 44., 420., 300.);
        let caret = rect(710., 74., 1., 16.);
        for width in [320., 420.] {
            assert_eq!(reveal_end(Some(px(width)), viewport, caret), None);
        }
        for top in [28., 344.] {
            assert_eq!(
                reveal_end(Some(px(800.)), viewport, rect(710., top, 1., 16.)),
                None
            );
        }
    }
}
