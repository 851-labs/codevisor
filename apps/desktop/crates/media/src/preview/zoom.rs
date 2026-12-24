use gpui::{Bounds, Pixels, Point, ScrollHandle, Size, point, px};

pub(super) struct Zoom {
    pub viewport: ScrollHandle,
    pub factor: f32,
    pub measured: Size<Pixels>,
    pub offset: Point<Pixels>,
    pub drag: Option<Point<Pixels>>,
}

impl Default for Zoom {
    fn default() -> Self {
        Self {
            viewport: ScrollHandle::new(),
            factor: 1.,
            measured: Size::default(),
            offset: Point::default(),
            drag: None,
        }
    }
}

impl Zoom {
    pub fn resize(&mut self, image: Size<Pixels>, viewport: Size<Pixels>) {
        if self.factor > 1. {
            let magnification = self.factor * fit(image, self.measured);
            self.factor = (magnification / fit(image, viewport)).max(1.);
            self.offset = constrain(image, viewport, self.factor, self.offset);
        }
        self.measured = viewport;
    }

    pub fn max_factor(&self, image: Size<Pixels>) -> f32 {
        maximum(fit(image, self.measured))
    }

    pub fn toggle(&mut self, image: Size<Pixels>, pointer: Point<Pixels>) {
        self.toggle_in(image, self.viewport.bounds(), pointer);
    }

    fn toggle_in(&mut self, image: Size<Pixels>, bounds: Bounds<Pixels>, pointer: Point<Pixels>) {
        let fit = fit(image, bounds.size);
        let delta = pointer - bounds.center() - self.offset;
        if delta.x.abs() > image.width * (fit * self.factor / 2.)
            || delta.y.abs() > image.height * (fit * self.factor / 2.)
        {
            return;
        }
        let factor = if self.factor > 1. {
            1.
        } else {
            (1. / fit).max(2.)
        };
        self.scale_in(image, bounds, factor, pointer);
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
        self.measured = bounds.size;
        let next = factor.clamp(1., maximum(fit(size, bounds.size)));
        let pivot = anchor - bounds.center();
        let offset = pivot + (self.offset - pivot) * (next / self.factor);
        self.factor = next;
        self.offset = constrain(size, bounds.size, self.factor, offset);
    }

    pub fn pan(&mut self, size: Size<Pixels>, delta: Point<Pixels>) {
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
    use super::{Bounds, Zoom, constrain, point, px};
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
        zoom.toggle_in(image, frame, point(px(60.), px(60.)));
        assert_eq!(zoom.factor, 1.);
        zoom.toggle_in(image, frame, frame.center());
        assert_eq!(zoom.factor, 5.);
        zoom.toggle_in(image, frame, frame.center());
        assert_eq!(zoom.factor, 1.);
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
}
