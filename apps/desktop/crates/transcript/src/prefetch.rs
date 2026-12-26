use crate::{TranscriptPane, feed::Request};
use gpui::{Context, ListState, Pixels, px};

#[derive(Default)]
pub(super) struct Prefetch {
    first_rendered: Option<usize>,
    requested: bool,
    last: Option<Request>,
}

impl Prefetch {
    pub fn scrolled(&mut self) {
        self.requested = true;
    }

    fn take_scroll(&mut self, following_tail: bool) -> bool {
        if following_tail {
            self.last = None;
            self.requested = false;
            return false;
        }
        std::mem::take(&mut self.requested)
    }

    pub fn rendered(&mut self, index: usize) {
        self.first_rendered = Some(self.first_rendered.map_or(index, |old| old.min(index)));
    }

    pub fn spliced(&mut self, start: usize) {
        let below_load_button = start == 1;
        if below_load_button || self.first_rendered.is_some_and(|first| start <= first) {
            self.first_rendered = None;
        }
    }

    fn distance(&self, list: &ListState, height: Pixels) -> Pixels {
        let measured = -list.scroll_px_offset_for_scrollbar().y;
        let top = list.logical_scroll_top();
        let unseen = self.first_rendered.unwrap_or(top.item_ix).min(top.item_ix);
        estimate(
            measured,
            top.offset_in_item,
            top.item_ix - unseen,
            unseen,
            height,
        )
    }

    fn near_top(&mut self, distance: Pixels, height: Pixels) -> bool {
        let threshold = px(600.).max(height * 1.5);
        if distance > threshold * 1.25 {
            self.last = None;
        }
        height > px(0.) && distance <= threshold
    }

    fn accept(&mut self, request: Request) -> bool {
        if self.last.as_ref() == Some(&request) {
            return false;
        }
        self.last = Some(request);
        true
    }
}

fn estimate(
    measured: Pixels,
    offset: Pixels,
    measured_rows: usize,
    unseen: usize,
    height: Pixels,
) -> Pixels {
    if unseen == 0 {
        return measured;
    }
    let mean = if measured_rows == 0 {
        height
    } else {
        ((measured - offset) / measured_rows as f32)
            .max(px(18.))
            .min(height)
    };
    measured + mean * unseen as f32
}

impl TranscriptPane {
    pub(super) fn prefetch_earlier(&mut self, cx: &mut Context<Self>) {
        if self.list.is_scrollbar_dragging() {
            self.cancel_position_restore();
            self.prefetch.scrolled();
            return;
        }
        if !self.prefetch.take_scroll(self.list.is_following_tail()) {
            return;
        }
        let height = self.list.viewport_bounds().size.height;
        let distance = self.prefetch.distance(&self.list, height);
        if self.prefetch.near_top(distance, height)
            && let Some(request) = self.earlier_request()
            && self.feed.is_some()
            && !self.pending.contains(&request)
            && self.prefetch.accept(request.clone())
        {
            self.load(request, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Prefetch, Request, estimate, px};

    #[test]
    fn short_and_tall_windows_use_the_same_prefetch_distances_as_swift() {
        let mut state = Prefetch::default();
        for (height, distance) in [(200., 600.), (400., 600.), (820., 1230.)] {
            assert!(state.near_top(px(distance), px(height)));
            assert!(!state.near_top(px(distance + 1.), px(height)));
        }
        assert!(!state.near_top(px(0.), px(0.)));
    }

    #[test]
    fn crossing_the_threshold_repeatedly_does_not_replay_the_same_request() {
        let mut state = Prefetch::default();
        let page = Request::Older("4".into());
        assert!(state.near_top(px(600.), px(300.)));
        assert!(state.accept(page.clone()));
        assert!(!state.near_top(px(750.), px(300.)));
        assert!(!state.accept(page.clone()));
        assert!(!state.near_top(px(751.), px(300.)));
        assert!(state.accept(page));
        assert!(state.accept(Request::EarlierActivity("4".into())));
        assert!(state.accept(Request::Older("1".into())));
    }

    #[test]
    fn following_latest_rearms_a_failed_page_without_requesting_it_at_the_tail() {
        let mut state = Prefetch::default();
        let page = Request::Older("4".into());
        assert!(!state.take_scroll(false));
        state.scrolled();
        assert!(state.take_scroll(false));
        assert!(state.accept(page.clone()));
        assert!(!state.take_scroll(false));
        assert!(!state.accept(page.clone()));
        state.scrolled();
        assert!(!state.take_scroll(true));
        assert!(!state.take_scroll(false));
        state.scrolled();
        assert!(state.take_scroll(false));
        assert!(state.accept(page));
    }

    #[test]
    fn prepending_below_a_retained_load_button_invalidates_the_old_measurements() {
        let mut state = Prefetch::default();
        state.rendered(0);
        state.rendered(1);
        state.spliced(1);
        assert!(state.first_rendered.is_none());
    }

    #[test]
    fn virtual_rows_above_the_measured_overdraw_are_not_zero_height() {
        let window = px(600.);
        assert_eq!(estimate(px(345.), px(45.), 3, 20, window), px(2345.));
        assert_eq!(estimate(px(345.), px(45.), 3, 0, window), px(345.));
        assert_eq!(estimate(px(5.), px(5.), 0, 2, window), px(1205.));
        let mut state = Prefetch::default();
        state.rendered(6);
        state.rendered(5);
        state.spliced(12);
        assert_eq!(state.first_rendered, Some(5));
        state.spliced(1);
        assert!(state.first_rendered.is_none());
    }
}
