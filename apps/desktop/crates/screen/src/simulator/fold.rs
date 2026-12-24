use gpui::{Bounds, ContentMask, Pixels, Point, Window, point, px};

#[derive(Clone, Copy)]
pub(super) struct Fold {
    sideways: bool,
    center: Point<f32>,
    pivot: Point<f32>,
    depth: f32,
    angles: [Option<f32>; 2],
}

#[derive(Clone, Copy)]
pub(super) struct Slice {
    origin: Point<f32>,
    scale: Point<f32>,
    pub shade: u8,
}

impl Slice {
    pub fn flat() -> Self {
        Self {
            origin: Point::default(),
            scale: point(1., 1.),
            shade: 0,
        }
    }

    pub fn apply(self, rect: Bounds<Pixels>) -> Bounds<Pixels> {
        let mut rect = rect.map(f32::from);
        rect.origin.x = self.origin.x + self.scale.x * rect.origin.x;
        rect.origin.y = self.origin.y + self.scale.y * rect.origin.y;
        rect.size.width *= self.scale.x;
        rect.size.height *= self.scale.y;
        rect.map(px)
    }
}

fn angles(hinge: f32) -> (f32, f32) {
    let hinge = hinge.clamp(0., 180.);
    if hinge >= 130. {
        let tilt = (180. - hinge) * 0.375;
        return (tilt, tilt);
    }
    let closing = 1. - hinge / 130.;
    (18.75 + 161.25 * closing, 18.75 * (1. - closing))
}

impl Fold {
    pub fn pair(
        canvas: Bounds<Pixels>,
        bezel: Bounds<Pixels>,
        cover: Option<Bounds<Pixels>>,
        held: usize,
        hinge: f32,
    ) -> (Self, Option<Self>) {
        let sideways = held % 2 == 1;
        let width = if sideways {
            canvas.size.height
        } else {
            canvas.size.width
        };
        let center = if sideways {
            point(canvas.center().x, bezel.center().y)
        } else {
            point(bezel.center().x, canvas.center().y)
        }
        .map(f32::from);
        let (left, right) = angles(hinge);
        let mut angles = [
            (left < 90.).then(|| left.to_radians()),
            (hinge > 0.).then(|| right.to_radians()),
        ];
        let flip = held >= 2;
        if flip {
            angles.swap(0, 1);
        }
        let mut inner = Self {
            sideways,
            center,
            pivot: center,
            depth: f32::from(width) * 3.,
            angles,
        };
        let outer = cover.map(|rect| {
            let mut edge = rect.center();
            match held {
                0 => edge.x = rect.left(),
                1 => edge.y = rect.top(),
                2 => edge.x = rect.right(),
                _ => edge.y = rect.bottom(),
            }
            let origin = edge.map(f32::from);
            inner.pivot = center + (origin - center) * (1. - hinge / 130.).clamp(0., 1.);
            let mut angles = [None, None];
            angles[usize::from(!flip)] = (left > 90.).then(|| (180. - left).to_radians());
            Self {
                center: origin,
                angles,
                ..inner
            }
        });
        (inner, outer)
    }

    fn axes(self, p: Point<f32>) -> Point<f32> {
        if self.sideways { point(p.y, p.x) } else { p }
    }

    fn zoom(self, x: f32, tilt: f32) -> f32 {
        1. / (1. - x.abs() * tilt.sin() / self.depth)
    }

    pub fn flatten(self, position: Point<Pixels>) -> Point<Pixels> {
        let p = self.axes(position.map(f32::from) - self.pivot);
        let Some(tilt) = self.angles[usize::from(p.x >= 0.)] else {
            return position;
        };
        let x = p.x / (tilt.cos() + p.x.abs() * tilt.sin() / self.depth);
        let local = point(x, p.y / self.zoom(x, tilt));
        (self.center + self.axes(local)).map(px)
    }

    fn slice(self, left: f32, right: f32, tilt: f32) -> (Slice, Bounds<Pixels>) {
        let start = left * tilt.cos() * self.zoom(left, tilt);
        let end = right * tilt.cos() * self.zoom(right, tilt);
        let scale = point(
            (end - start) / (right - left),
            self.zoom((left + right) / 2., tilt),
        );
        let center = self.axes(self.center);
        let pivot = self.axes(self.pivot);
        let origin = point(
            pivot.x + start - (center.x + left) * scale.x,
            pivot.y - center.y * scale.y,
        );
        let slice = Slice {
            origin: self.axes(origin),
            scale: self.axes(scale),
            shade: (153. * (1. - tilt.cos())).round() as u8,
        };
        let bounds = Bounds::from_corners(
            self.axes(point(pivot.x + start, pivot.y - 2. * self.depth)),
            self.axes(point(pivot.x + end, pivot.y + 2. * self.depth)),
        );
        (slice, bounds.map(px))
    }

    pub fn outline(self, frame: Bounds<Pixels>) -> Option<Bounds<Pixels>> {
        let a = self.axes(frame.origin.map(f32::from) - self.center);
        let b = self.axes(frame.bottom_right().map(f32::from) - self.center);
        let mut bounds: Option<Bounds<Pixels>> = None;
        for (i, angle) in self.angles.into_iter().enumerate() {
            let Some(tilt) = angle else {
                continue;
            };
            let (left, right) = if i == 0 {
                (a.x, b.x.min(0.))
            } else {
                (a.x.max(0.), b.x)
            };
            if left >= right {
                continue;
            }
            let l = self.zoom(left, tilt);
            let r = self.zoom(right, tilt);
            let min = self.pivot + self.axes(point(left * tilt.cos() * l, (a.y * l).min(a.y * r)));
            let max = self.pivot + self.axes(point(right * tilt.cos() * r, (b.y * l).max(b.y * r)));
            let half = Bounds::from_corners(min.map(px), max.map(px));
            bounds = Some(bounds.map_or(half, |old| old.union(&half)));
        }
        bounds
    }

    pub fn paint(self, window: &mut Window, mut paint: impl FnMut(Slice, &mut Window)) {
        let extent = self.depth / 4.;
        for (side, angle) in self.angles.into_iter().enumerate() {
            let Some(tilt) = angle else {
                continue;
            };
            let count = (extent * tilt.sin() / 3.).ceil().clamp(1., 64.) as i32;
            let offset = if side == 0 { -count } else { 0 };
            let edge = |i| extent * i as f32 / count as f32;
            for i in offset..offset + count {
                let (slice, bounds) = self.slice(edge(i), edge(i + 1), tilt);
                window
                    .with_content_mask(Some(ContentMask { bounds }), |window| paint(slice, window));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;

    #[test]
    fn touch_and_rendering_agree_on_both_halves_in_all_orientations() {
        let rect = Bounds::new(point(px(20.), px(30.)), size(px(500.), px(700.)));
        for held in 0..4 {
            let (fold, _) = Fold::pair(rect, rect, None, held, 130.);
            for x in [-240., -30., 0., 120., 240.] {
                let (slice, clip) = fold.slice(x - 2., x + 2., 18.75_f32.to_radians());
                let expected = (fold.center + fold.axes(point(x, -130.))).map(px);
                let projected = slice
                    .apply(Bounds::new(expected, Default::default()))
                    .origin;
                assert!(clip.contains(&projected));
                let original = fold.flatten(projected);
                assert!((original.x - expected.x).abs() < px(0.01));
                assert!((original.y - expected.y).abs() < px(0.01));
            }
        }
    }

    #[test]
    fn a_button_outline_stays_on_its_leaf_and_disappears_when_folded_away() {
        let body = Bounds::new(point(px(0.), px(0.)), size(px(600.), px(800.)));
        for held in 0..4 {
            let (fold, _) = Fold::pair(body, body, None, held, 130.);
            let sign = if held < 2 { -1. } else { 1. };
            let center = (fold.center + fold.axes(point(280. * sign, -60.))).map(px);
            let button = Bounds::centered_at(center, size(px(10.), px(10.)));
            let projected = fold.outline(button).unwrap();
            assert!(projected.size.width < px(12.) && projected.size.height < px(12.));
            assert!(button.contains(&fold.flatten(projected.center())));
            let (closed, _) = Fold::pair(body, body, None, held, 45.);
            assert!(closed.outline(button).is_none());
        }
    }

    #[test]
    fn hinge_turns_the_cover_over_and_centers_it_as_the_inner_screen_closes() {
        assert_eq!(angles(130.), (18.75, 18.75));
        assert_eq!(angles(180.), (0., 0.));
        assert_eq!(angles(0.), (180., 0.));
        let body = Bounds::new(point(px(0.), px(0.)), size(px(840.), px(800.)));
        let cover = Bounds::centered_at(body.center(), size(px(420.), px(800.)));
        for held in 0..4 {
            let (inner, outer) = Fold::pair(body, body, Some(cover), held, 0.);
            let outer = outer.unwrap();
            assert_eq!(inner.angles, [None, None]);
            assert_eq!(inner.pivot, outer.center);
            assert_eq!(outer.angles[usize::from(held < 2)], Some(0.));
            let (inner, outer) = Fold::pair(body, body, Some(cover), held, 160.);
            assert_eq!(inner.pivot, inner.center);
            assert_eq!(outer.unwrap().angles, [None, None]);
        }
    }
}
