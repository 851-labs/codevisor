use super::Tab;
use gpui::{Pixels, ScrollHandle, ease_in_out, px};
use std::time::{Duration, Instant};

pub(super) const INSET: Pixels = px(40.);
const OVERFLOW_TOLERANCE: Pixels = px(1.);
const SLIDE: Duration = Duration::from_millis(280);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Edge {
    Leading,
    Trailing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Viewport {
    width: Pixels,
    limit: Pixels,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Frame {
    pub left: Pixels,
    pub width: Pixels,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Position {
    pub indicator: Frame,
    pub offset: Pixels,
}

struct Slide {
    start: Instant,
    from: Position,
    to: Position,
}

#[derive(Clone, Copy, Eq, PartialEq)]
struct Selection {
    viewport: Viewport,
    tab: Tab,
    frame: Frame,
}

#[derive(Default)]
pub(super) struct Scroll {
    selection: Option<Selection>,
    slide: Option<Slide>,
}

impl Viewport {
    pub fn read(handle: &ScrollHandle) -> Self {
        Self {
            width: handle.bounds().size.width,
            limit: handle.max_offset().x,
        }
    }

    pub fn offset(self, handle: &ScrollHandle) -> Pixels {
        (-handle.offset().x).clamp(px(0.), self.limit)
    }

    pub fn overflow(self, offset: Pixels, edge: Edge) -> bool {
        let remaining = match edge {
            Edge::Leading => offset,
            Edge::Trailing => self.limit - offset,
        };
        remaining > OVERFLOW_TOLERANCE
    }

    fn page(self, offset: Pixels, edge: Edge) -> Pixels {
        let distance = (self.width - INSET * 2.).max(px(0.));
        self.snap(match edge {
            Edge::Leading => offset - distance,
            Edge::Trailing => offset + distance,
        })
    }

    fn reveal(self, offset: Pixels, tab: Frame) -> Pixels {
        let left = tab.left - INSET;
        let right = tab.left + tab.width + INSET;
        if left < offset {
            self.snap(left)
        } else if right > offset + self.width {
            self.snap(right - self.width)
        } else {
            offset
        }
    }

    fn snap(self, offset: Pixels) -> Pixels {
        let snap = INSET.min(self.limit * 0.5);
        if offset < snap {
            px(0.)
        } else if offset > self.limit - snap {
            self.limit
        } else {
            offset
        }
    }
}

impl Scroll {
    pub fn measured(&self) -> bool {
        self.selection.is_some()
    }

    pub fn layout(
        &mut self,
        viewport: Viewport,
        offset: Pixels,
        tab: Tab,
        frame: Frame,
        now: Instant,
        animate: bool,
    ) -> Position {
        let selection = Selection {
            viewport,
            tab,
            frame,
        };
        let previous = self.selection.replace(selection);
        if previous == Some(selection) {
            return self.current(
                Position {
                    offset,
                    indicator: frame,
                },
                now,
                animate,
            );
        }

        let target = |offset| Position {
            offset: viewport.reveal(offset, frame),
            indicator: frame,
        };
        let can_slide =
            |old: &Selection| animate && old.tab != tab && old.viewport.width == viewport.width;
        let Some(old) = previous.filter(can_slide) else {
            self.slide = None;
            return target(offset);
        };

        let from = self.current(
            Position {
                offset,
                indicator: old.frame,
            },
            now,
            true,
        );
        self.slide = Some(Slide {
            start: now,
            from,
            to: target(from.offset),
        });
        from
    }

    pub fn page(&mut self, edge: Edge, offset: Pixels, now: Instant) {
        let Some(Selection {
            viewport,
            frame: indicator,
            ..
        }) = self.selection
        else {
            return;
        };
        let from = self.current(Position { offset, indicator }, now, true);
        let to = Position {
            offset: viewport.page(from.offset, edge),
            indicator,
        };
        self.slide = Some(Slide {
            start: now,
            from,
            to,
        });
    }

    pub fn interrupt(&mut self) {
        self.slide = None;
    }

    pub fn moving(&self) -> bool {
        self.slide.is_some()
    }

    pub fn moving_indicator(&self) -> bool {
        self.slide
            .as_ref()
            .is_some_and(|slide| slide.from.indicator != slide.to.indicator)
    }

    fn current(&mut self, rest: Position, now: Instant, animate: bool) -> Position {
        let Some(slide) = &self.slide else {
            return rest;
        };
        let elapsed = now.saturating_duration_since(slide.start);
        if !animate || elapsed >= SLIDE {
            let end = slide.to;
            self.slide = None;
            return end;
        }
        slide.at(elapsed)
    }
}

impl Slide {
    fn at(&self, elapsed: Duration) -> Position {
        let fraction = ease_in_out(elapsed.as_secs_f32() / SLIDE.as_secs_f32());
        let tween = |start: Pixels, end: Pixels| start + (end - start) * fraction;
        Position {
            offset: tween(self.from.offset, self.to.offset),
            indicator: Frame {
                left: tween(self.from.indicator.left, self.to.indicator.left),
                width: tween(self.from.indicator.width, self.to.indicator.width),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::TabStrip;
    use super::*;

    fn viewport(width: f32, content: f32) -> Viewport {
        Viewport {
            width: px(width),
            limit: px((content - width).max(0.)),
        }
    }

    fn frame(left: f32, width: f32) -> Frame {
        Frame {
            left: px(left),
            width: px(width),
        }
    }

    #[test]
    fn paging_excludes_the_fades_and_snaps_away_short_end_fragments() {
        let view = viewport(220., 520.);
        assert_eq!(view.page(px(0.), Edge::Trailing), px(140.));
        assert_eq!(view.page(px(140.), Edge::Trailing), px(300.));
        assert_eq!(view.page(px(300.), Edge::Leading), px(160.));
        assert_eq!(view.page(px(160.), Edge::Leading), px(0.));
        assert!(!view.overflow(px(1.), Edge::Leading));
        assert!(view.overflow(px(2.), Edge::Leading));
        assert!(view.overflow(px(298.), Edge::Trailing));
        assert!(!view.overflow(px(299.), Edge::Trailing));
    }

    #[test]
    fn revealing_a_tab_clears_the_nearer_fade_without_recentering_visible_tabs() {
        let view = viewport(260., 446.);
        let middle = frame(205., 72.);
        assert_eq!(view.reveal(px(0.), middle), px(57.));
        assert_eq!(view.reveal(px(100.), middle), px(100.));
        assert_eq!(view.reveal(px(186.), frame(146., 59.)), px(106.));
        assert_eq!(view.reveal(px(186.), frame(10., 60.)), px(0.));
        assert_eq!(view.reveal(px(0.), frame(376., 60.)), px(186.));
    }

    #[test]
    fn short_overflow_splits_the_snap_zone_between_both_edges() {
        let view = viewport(380., 420.);
        assert_eq!(view.reveal(px(0.), frame(289., 70.)), px(0.));
        assert_eq!(view.reveal(px(0.), frame(290., 70.)), px(20.));
        assert_eq!(view.reveal(px(0.), frame(291., 70.)), px(40.));
        let fitting = viewport(480., 420.);
        assert!(!fitting.overflow(px(0.), Edge::Trailing));
        assert_eq!(fitting.reveal(px(0.), frame(10., 60.)), px(0.));
    }

    #[test]
    fn inserting_harness_reveals_offscreen_files_at_the_same_width() {
        let mut scroll = Scroll::default();
        let now = Instant::now();
        let initial = scroll.layout(
            viewport(260., 360.),
            px(0.),
            Tab::Files,
            frame(290., 60.),
            now,
            true,
        );
        assert_eq!(initial.offset, px(100.));

        let chat = viewport(260., 446.);
        let files = frame(376., 60.);
        assert!(files.left > initial.offset + chat.width);
        let moved = scroll.layout(chat, initial.offset, Tab::Files, files, now, true);
        assert_eq!(moved.indicator, files);
        assert_eq!(moved.offset, px(186.));
        assert!(chat.overflow(moved.offset, Edge::Leading));
        assert!(!chat.overflow(moved.offset, Edge::Trailing));
        assert!(!scroll.moving());

        let manual = scroll.layout(chat, px(32.), Tab::Files, files, now, true);
        assert_eq!(manual.offset, px(32.));
    }

    #[test]
    fn removing_harness_reveals_info_even_when_its_frame_stays_put() {
        let mut scroll = Scroll::default();
        let now = Instant::now();
        let chat = viewport(260., 446.);
        let info = frame(10., 60.);
        scroll.layout(chat, px(0.), Tab::Info, info, now, false);
        let manual = scroll.layout(chat, px(100.), Tab::Info, info, now, false);
        assert_eq!(manual.offset, px(100.));

        let workspace = viewport(260., 360.);
        let restored = scroll.layout(workspace, manual.offset, Tab::Info, info, now, false);
        assert_eq!(restored.offset, px(0.));
        assert!(!scroll.moving());
    }

    #[test]
    fn reactivating_files_cancels_paging_and_reveals_once_with_or_without_motion() {
        let now = Instant::now();
        let view = viewport(260., 446.);
        let files = frame(376., 60.);
        for (animate, page_offset) in [(true, 93.), (false, 0.)] {
            let mut tabs = TabStrip::default();
            let layout = |tabs: &mut TabStrip, offset, time| {
                tabs.scroll
                    .layout(view, offset, Tab::Files, files, time, animate)
            };
            let selected = layout(&mut tabs, px(0.), now);
            tabs.scroll.page(Edge::Leading, selected.offset, now);
            let halfway = now + SLIDE / 2;
            let paged = layout(&mut tabs, selected.offset, halfway);
            assert_eq!(paged.offset, px(page_offset));

            tabs.reveal_selected();
            let revealed = layout(&mut tabs, paged.offset, halfway);
            assert_eq!(revealed.offset, px(186.));
            assert_eq!(revealed.indicator, files);
            assert!(!tabs.scroll.moving());

            let manual = layout(&mut tabs, px(32.), now + SLIDE);
            assert_eq!(manual.offset, px(32.));
        }
    }

    #[test]
    fn selecting_during_a_slide_reveals_from_the_interpolated_position() {
        let mut scroll = Scroll::default();
        let now = Instant::now();
        let view = viewport(260., 446.);
        let info = frame(10., 60.);
        let files = frame(376., 60.);
        let middle = frame(205., 72.);
        let initial = scroll.layout(view, px(0.), Tab::Info, info, now, true);
        assert_eq!(
            scroll.layout(view, px(0.), Tab::Files, files, now, true),
            initial
        );
        let halfway = now + SLIDE / 2;
        let retargeted = scroll.layout(view, px(0.), Tab::Media, middle, halfway, true);
        assert_eq!(retargeted.offset, px(93.));
        assert_eq!(retargeted.indicator, frame(193., 60.));
        assert!(scroll.moving_indicator());
        let end = scroll.layout(
            view,
            retargeted.offset,
            Tab::Media,
            middle,
            halfway + SLIDE,
            true,
        );
        assert_eq!(end.offset, retargeted.offset);
        assert_eq!(end.indicator, middle);
        assert!(!scroll.moving());
    }

    #[test]
    fn manual_scroll_survives_repaints_and_yields_to_resize_or_selection() {
        let mut scroll = Scroll::default();
        let now = Instant::now();
        let view = viewport(260., 446.);
        let files = frame(376., 60.);
        let initial = scroll.layout(view, px(0.), Tab::Files, files, now, true);
        assert_eq!(initial.offset, px(186.));
        scroll.page(Edge::Leading, initial.offset, now);
        assert!(!scroll.moving_indicator());
        let midway = scroll.layout(
            view,
            initial.offset,
            Tab::Files,
            files,
            now + Duration::from_millis(140),
            true,
        );
        assert_eq!(midway.offset, px(93.));
        assert_eq!(midway.indicator, files);
        scroll.interrupt();
        let later = now + Duration::from_secs(1);
        assert_eq!(
            scroll
                .layout(view, px(32.), Tab::Files, files, later, true)
                .offset,
            px(32.)
        );
        let resized = scroll.layout(
            viewport(300., 446.),
            px(32.),
            Tab::Files,
            files,
            later,
            true,
        );
        assert_eq!(resized.offset, px(146.));
        let changed = scroll.layout(
            viewport(300., 446.),
            resized.offset,
            Tab::Info,
            frame(10., 60.),
            later,
            false,
        );
        assert_eq!(changed.offset, px(0.));
    }
}
