use gpui::{Bounds, Pixels, Point, ScrollHandle, Size, ease_in_out, point, px};
use std::time::{Duration, Instant};

const FIT_TOLERANCE: f32 = 0.01;
const TOGGLE_DURATION: Duration = Duration::from_millis(250);

pub(super) struct Zoom {
    pub viewport: ScrollHandle,
    pub factor: f32,
    pub measured: Size<Pixels>,
    pub offset: Point<Pixels>,
    pub lightbox: bool,
    fits_bounds: bool,
    motion: Motion,
}

#[derive(Clone, Copy)]
enum Motion {
    Idle,
    Drag {
        pointer: Point<Pixels>,
        offset: Point<Pixels>,
    },
    Toggle {
        start: Instant,
        scale: Scale,
    },
}

#[derive(Clone, Copy)]
struct Scale {
    from: f32,
    to: f32,
    pivot: Point<Pixels>,
    offset: Point<Pixels>,
}

impl Default for Zoom {
    fn default() -> Self {
        Self {
            viewport: ScrollHandle::new(),
            factor: 1.,
            measured: Size::default(),
            offset: Point::default(),
            lightbox: false,
            fits_bounds: true,
            motion: Motion::Idle,
        }
    }
}

impl Zoom {
    pub fn resize(&mut self, image: Size<Pixels>, viewport: Size<Pixels>) {
        if let Motion::Toggle { scale, .. } = self.motion {
            self.apply(image, scale, scale.to);
        }
        self.motion = Motion::Idle;
        if self.fits_bounds {
            self.factor = 1.;
            self.offset = Point::default();
        } else {
            let previous = fit(image, self.measured);
            let next = fit(image, viewport);
            self.factor = (self.factor * previous / next).clamp(1., maximum(next));
            self.fits_bounds = self.factor == 1.;
            self.offset = constrain(image, viewport, self.factor, self.offset);
        }
        self.measured = viewport;
    }

    pub fn max_factor(&self, image: Size<Pixels>) -> f32 {
        maximum(fit(image, self.measured))
    }

    pub fn toggle(&mut self, image: Size<Pixels>, pointer: Point<Pixels>, start: Option<Instant>) {
        self.toggle_in(image, self.viewport.bounds(), pointer, start);
    }

    fn toggle_in(
        &mut self,
        image: Size<Pixels>,
        bounds: Bounds<Pixels>,
        pointer: Point<Pixels>,
        start: Option<Instant>,
    ) {
        self.end_drag();
        let fit = fit(image, bounds.size);
        let delta = pointer - bounds.center() - self.offset;
        if delta.x.abs() > image.width * (fit * self.factor / 2.)
            || delta.y.abs() > image.height * (fit * self.factor / 2.)
        {
            return;
        }
        let factor = if self.fits_bounds {
            (1. / fit).max(2.).min(maximum(fit))
        } else {
            1.
        };
        self.fits_bounds = factor == 1.;
        self.set_scale(image, bounds, factor, pointer, start);
    }

    pub fn scale(&mut self, size: Size<Pixels>, factor: f32, anchor: Option<Point<Pixels>>) {
        let bounds = self.viewport.bounds();
        self.scale_in(
            size,
            bounds,
            factor,
            anchor.unwrap_or_else(|| bounds.center()),
        );
    }

    fn scale_in(
        &mut self,
        size: Size<Pixels>,
        bounds: Bounds<Pixels>,
        factor: f32,
        anchor: Point<Pixels>,
    ) {
        let fit = fit(size, bounds.size);
        let next = factor.clamp(1., maximum(fit));
        self.fits_bounds = (next * fit - fit).abs() < FIT_TOLERANCE;
        self.set_scale(size, bounds, next, anchor, None);
    }

    fn set_scale(
        &mut self,
        size: Size<Pixels>,
        bounds: Bounds<Pixels>,
        factor: f32,
        anchor: Point<Pixels>,
        start: Option<Instant>,
    ) {
        self.measured = bounds.size;
        let scale = Scale {
            from: self.factor,
            to: factor,
            pivot: anchor - bounds.center(),
            offset: self.offset,
        };
        if let Some(start) = start
            && scale.from != scale.to
        {
            self.motion = Motion::Toggle { start, scale };
        } else {
            self.motion = Motion::Idle;
            self.apply(size, scale, scale.to);
        }
    }

    pub fn animating(&self) -> bool {
        matches!(self.motion, Motion::Toggle { .. })
    }

    pub fn advance(&mut self, image: Size<Pixels>, now: Option<Instant>) -> bool {
        let Motion::Toggle { start, scale } = self.motion else {
            return false;
        };
        let elapsed = now.map_or(TOGGLE_DURATION, |now| now.saturating_duration_since(start));
        let factor = if elapsed >= TOGGLE_DURATION {
            self.motion = Motion::Idle;
            scale.to
        } else {
            let progress = ease_in_out(elapsed.as_secs_f32() / TOGGLE_DURATION.as_secs_f32());
            scale.from + (scale.to - scale.from) * progress
        };
        self.apply(image, scale, factor);
        true
    }

    fn apply(&mut self, image: Size<Pixels>, scale: Scale, factor: f32) {
        let offset = scale.pivot + (scale.offset - scale.pivot) * (factor / scale.from);
        self.factor = factor;
        self.offset = constrain(image, self.measured, factor, offset);
    }

    pub fn begin_drag(&mut self, pointer: Point<Pixels>) {
        if self.factor == 1. {
            return;
        }
        self.motion = Motion::Drag {
            pointer,
            offset: self.offset,
        };
    }

    pub fn drag_to(&mut self, image: Size<Pixels>, position: Point<Pixels>) -> bool {
        let Motion::Drag { pointer, offset } = self.motion else {
            return false;
        };
        let next = constrain(
            image,
            self.measured,
            self.factor,
            offset + (position - pointer),
        );
        let moved = next != self.offset;
        self.offset = next;
        moved
    }

    pub fn end_drag(&mut self) {
        if matches!(self.motion, Motion::Drag { .. }) {
            self.motion = Motion::Idle;
        }
    }

    pub fn pan(&mut self, size: Size<Pixels>, delta: Point<Pixels>) {
        self.motion = Motion::Idle;
        self.offset = constrain(
            size,
            self.viewport.bounds().size,
            self.factor,
            self.offset + delta,
        );
    }
}

fn fit(image: Size<Pixels>, viewport: Size<Pixels>) -> f32 {
    if image.width <= px(0.)
        || image.height <= px(0.)
        || viewport.width <= px(0.)
        || viewport.height <= px(0.)
    {
        return 1.;
    }
    (viewport.width / image.width).min(viewport.height / image.height)
}

fn maximum(fit: f32) -> f32 {
    (8. / fit).max(1.)
}

fn constrain(
    image: Size<Pixels>,
    viewport: Size<Pixels>,
    zoom: f32,
    offset: Point<Pixels>,
) -> Point<Pixels> {
    if zoom == 1. {
        return Point::default();
    }
    let fit = fit(image, viewport);
    let clamp = |value: Pixels, edge: Pixels, frame: Pixels| {
        let limit = ((edge * (zoom * fit) - frame) / 2.).max(px(0.));
        value.clamp(-limit, limit)
    };
    point(
        clamp(offset.x, image.width, viewport.width),
        clamp(offset.y, image.height, viewport.height),
    )
}

#[cfg(test)]
mod tests {
    use super::{Bounds, Instant, TOGGLE_DURATION, Zoom, constrain, point, px};
    use gpui::size;

    #[test]
    fn zoom_preserves_the_point_under_the_mouse_and_recenters_on_fit() {
        let mut zoom = Zoom::default();
        let bounds = Bounds::new(point(px(40.), px(20.)), size(px(200.), px(100.)));
        let anchor = point(px(170.), px(90.));
        zoom.scale_in(bounds.size, bounds, 2., anchor);
        assert_eq!(zoom.offset, point(px(-30.), px(-20.)));
        zoom.scale_in(bounds.size, bounds, 20., anchor);
        assert_eq!(zoom.factor, 8.);
        zoom.scale_in(bounds.size, bounds, 0.8, anchor);
        assert_eq!(zoom.factor, 1.);
        assert_eq!(zoom.offset, point(px(0.), px(0.)));
    }

    #[test]
    fn double_click_ignores_letterboxing_and_shows_large_images_at_natural_size() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(50.), px(50.)), size(px(200.), px(200.)));
        let image = size(px(1000.), px(400.));
        zoom.toggle_in(image, frame, point(px(60.), px(60.)), None);
        assert_eq!(zoom.factor, 1.);
        zoom.toggle_in(image, frame, frame.center(), None);
        assert_eq!(zoom.factor, 5.);
        zoom.toggle_in(image, frame, frame.center(), None);
        assert_eq!(zoom.factor, 1.);
    }

    #[test]
    fn double_click_doubles_fit_up_to_the_magnification_limit() {
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(200.)));
        for (edge, expected) in [(100., 2.), (40., 1.6), (20., 1.)] {
            let mut zoom = Zoom::default();
            let image = size(px(edge), px(edge));
            zoom.toggle_in(image, frame, frame.center(), None);
            assert_eq!(zoom.factor, expected);
            assert!(!zoom.animating());
            zoom.toggle_in(image, frame, frame.center(), None);
            assert_eq!(zoom.factor, 1.);
        }
    }

    #[test]
    fn a_capped_double_click_still_toggles_back_when_eight_times_is_close_to_fit() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(2046.), px(1023.)));
        let image = size(px(256.), px(128.));
        zoom.toggle_in(image, frame, frame.center(), None);
        assert!(zoom.factor > 1.);
        zoom.toggle_in(image, frame, frame.center(), None);
        assert_eq!(zoom.factor, 1.);
    }

    #[test]
    fn fit_tolerance_uses_absolute_magnification_without_swallowing_small_pinch_steps() {
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(100.)));
        let image = size(px(800.), px(400.));
        let mut zoom = Zoom::default();
        zoom.scale_in(image, frame, 1.02, frame.center());
        assert_eq!(zoom.factor, 1.02);
        zoom.toggle_in(image, frame, frame.center(), None);
        assert_eq!(zoom.factor, 4.);

        zoom.scale_in(image, frame, 1.02, frame.center());
        zoom.resize(image, size(px(100.), px(50.)));
        assert_eq!(zoom.factor, 1.);

        let small = size(px(50.), px(25.));
        zoom.scale_in(small, frame, 1.005, frame.center());
        zoom.toggle_in(small, frame, frame.center(), None);
        assert_eq!(zoom.factor, 1.);

        let large = size(px(20000.), px(10000.));
        zoom.scale_in(large, frame, 2., frame.center());
        zoom.toggle_in(large, frame, frame.center(), None);
        assert_eq!(zoom.factor, 1.);
    }

    #[test]
    fn animated_toggle_stays_anchored_and_finishes_on_fit_after_mouse_up() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(40.), px(20.)), size(px(200.), px(100.)));
        let pointer = point(px(170.), px(90.));
        let start = Instant::now();
        zoom.toggle_in(frame.size, frame, pointer, Some(start));
        zoom.end_drag();
        assert_eq!(zoom.factor, 1.);
        zoom.advance(frame.size, Some(start + TOGGLE_DURATION / 2));
        assert_eq!(zoom.factor, 1.5);
        assert_eq!(zoom.offset, point(px(-15.), px(-10.)));
        let end = start + TOGGLE_DURATION;
        zoom.advance(frame.size, Some(end));
        assert_eq!(zoom.factor, 2.);
        assert_eq!(zoom.offset, point(px(-30.), px(-20.)));
        assert!(!zoom.animating());

        zoom.toggle_in(frame.size, frame, pointer, Some(end));
        zoom.advance(frame.size, Some(end + TOGGLE_DURATION));
        assert_eq!(zoom.factor, 1.);
        assert_eq!(zoom.offset, point(px(0.), px(0.)));
    }

    #[test]
    fn direct_zoom_interrupts_the_animation_and_ignores_queued_frames() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(100.)));
        let start = Instant::now();
        zoom.toggle_in(frame.size, frame, frame.center(), Some(start));
        zoom.advance(frame.size, Some(start + TOGGLE_DURATION / 2));
        zoom.scale_in(frame.size, frame, 3., frame.center());
        assert!(!zoom.advance(frame.size, Some(start + TOGGLE_DURATION)));
        assert_eq!(zoom.factor, 3.);
    }

    #[test]
    fn resizing_during_a_toggle_preserves_the_target_magnification() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(100.)));
        let start = Instant::now();
        zoom.toggle_in(frame.size, frame, frame.center(), Some(start));
        zoom.advance(frame.size, Some(start + TOGGLE_DURATION / 2));
        zoom.resize(frame.size, size(px(100.), px(50.)));
        assert_eq!(zoom.factor, 4.);
        assert!(!zoom.animating());
    }

    #[test]
    fn resize_keeps_the_magnification_and_limits_zoom_relative_to_the_original() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(100.)));
        let image = size(px(100.), px(50.));
        zoom.scale_in(image, frame, 9., frame.center());
        assert_eq!(zoom.factor, 4.);
        zoom.resize(image, size(px(400.), px(200.)));
        assert_eq!(zoom.factor, 2.);
        zoom.resize(image, size(px(1200.), px(600.)));
        assert_eq!(zoom.factor, 1.);
        zoom.resize(image, frame.size);
        assert_eq!(zoom.factor, 1.);
    }

    #[test]
    fn panning_stops_at_the_picture_edges_and_centers_the_short_axis() {
        let image = size(px(500.), px(100.));
        let viewport = size(px(200.), px(200.));
        let offset = constrain(image, viewport, 2., point(px(300.), px(-100.)));
        assert_eq!(offset, point(px(100.), px(0.)));
    }

    #[test]
    fn entering_with_the_button_held_or_moving_after_release_cannot_start_a_pan() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(100.)));
        zoom.scale_in(frame.size, frame, 2., frame.center());
        let inside = point(px(20.), px(30.));
        assert!(!zoom.drag_to(frame.size, inside));
        assert!(!zoom.drag_to(frame.size, frame.center()));
        assert_eq!(zoom.offset, point(px(0.), px(0.)));

        zoom.begin_drag(inside);
        assert!(zoom.drag_to(frame.size, frame.center()));
        zoom.end_drag();
        assert!(!zoom.drag_to(frame.size, inside));
        assert_eq!(zoom.offset, point(px(80.), px(20.)));
    }

    #[test]
    fn dragging_back_from_a_clamped_edge_uses_the_original_pointer_and_offset() {
        let mut zoom = Zoom::default();
        let frame = Bounds::new(point(px(0.), px(0.)), size(px(200.), px(100.)));
        zoom.scale_in(frame.size, frame, 2., point(px(70.), px(60.)));
        zoom.begin_drag(point(px(20.), px(80.)));
        zoom.drag_to(frame.size, point(px(190.), px(5.)));
        assert_eq!(zoom.offset, point(px(100.), px(-50.)));
        zoom.drag_to(frame.size, point(px(150.), px(10.)));
        assert_eq!(zoom.offset, point(px(100.), px(-50.)));
        zoom.drag_to(frame.size, point(px(40.), px(70.)));
        assert_eq!(zoom.offset, point(px(50.), px(-20.)));
    }
}
