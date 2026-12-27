use gpui::{Bounds, Pixels, ScrollHandle, px};
use std::cell::Cell;

#[derive(Default)]
pub(in crate::desk) struct Reveal {
    previous: Cell<Option<usize>>,
}

impl Reveal {
    pub(in crate::desk) fn request(&self) {
        self.previous.set(None);
    }

    pub(super) fn update(&self, scroll: &ScrollHandle, selected: Option<usize>) {
        let target = self.target(selected, |old| row_visible(scroll, old));
        if let Some(index) = target {
            scroll.scroll_to_item(index);
        }
    }

    #[cfg(all(
        debug_assertions,
        feature = "ui-frames",
        any(target_os = "macos", target_os = "linux")
    ))]
    pub(super) fn selected_visible(&self, scroll: &ScrollHandle) -> bool {
        self.previous
            .get()
            .is_some_and(|index| row_visible(scroll, index))
    }

    fn target(
        &self,
        selected: Option<usize>,
        was_visible: impl FnOnce(usize) -> bool,
    ) -> Option<usize> {
        let previous = self.previous.replace(selected);
        selected.filter(|_| previous.is_none_or(was_visible))
    }
}

fn row_visible(scroll: &ScrollHandle, index: usize) -> bool {
    scroll
        .bounds_for_item(index)
        .is_some_and(|item| visible(scroll.bounds(), item, scroll.offset().y))
}

fn visible(viewport: Bounds<Pixels>, row: Bounds<Pixels>, offset: Pixels) -> bool {
    row.top() + offset >= viewport.top() - px(0.5)
        && row.bottom() + offset <= viewport.bottom() + px(0.5)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    fn bounds(y: f32, height: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(0.), px(y)), size(px(270.), px(height)))
    }

    #[test]
    fn restored_selection_follows_late_sections_and_footer_resizing() {
        let reveal = Reveal::default();
        assert_eq!(reveal.target(None, |_| false), None);
        assert_eq!(reveal.target(Some(17), |_| false), Some(17));
        assert_eq!(reveal.target(Some(20), |old| old == 17), Some(20));
        assert_eq!(reveal.target(Some(20), |old| old == 20), Some(20));
    }

    #[test]
    fn scrolling_away_wins_until_navigation_requests_the_row_again() {
        let reveal = Reveal::default();
        assert_eq!(reveal.target(Some(5), |_| false), Some(5));
        assert_eq!(reveal.target(Some(7), |_| false), None);
        assert_eq!(reveal.target(Some(7), |_| false), None);
        reveal.request();
        assert_eq!(reveal.target(Some(7), |_| false), Some(7));
        assert_eq!(reveal.target(None, |_| true), None);
        assert_eq!(reveal.target(Some(31), |_| false), Some(31));
    }

    #[test]
    fn rows_must_fit_inside_the_last_viewport_after_scrolling() {
        let viewport = bounds(52., 700.);
        let row = bounds(900., 41.);
        assert!(visible(viewport, row, px(-189.)));
        assert!(visible(viewport, row, px(-848.)));
        assert!(visible(viewport, row, px(-188.75)));
        assert!(!visible(viewport, row, px(-188.)));
        assert!(!visible(viewport, row, px(-849.)));
    }
}
