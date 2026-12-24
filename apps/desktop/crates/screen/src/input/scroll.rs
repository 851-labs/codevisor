use gpui::{ScrollDelta, px};

#[derive(Default)]
pub(crate) struct Scroll {
    x: f64,
    y: f64,
}

impl Scroll {
    pub fn add(&mut self, delta: ScrollDelta) -> Option<(i32, i32)> {
        let d = delta.pixel_delta(px(12.)).map(f32::from);
        if !d.x.is_finite() || !d.y.is_finite() {
            return None;
        }
        let extract = |carry: &mut f64, value: f32| {
            let total = (*carry + f64::from(value)).clamp(-4096., 4096.);
            *carry = total.fract();
            total as i32
        };
        let delta = (extract(&mut self.x, d.x), extract(&mut self.y, d.y));
        (delta != (0, 0)).then_some(delta)
    }
}

pub(crate) fn crown(delta: ScrollDelta) -> Option<f32> {
    let change = match delta {
        ScrollDelta::Pixels(p) => f32::from(p.y) / 40.,
        ScrollDelta::Lines(p) => p.y,
    };
    (change.is_finite() && change != 0.).then_some(change)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::point;

    fn pixels(x: f32, y: f32) -> ScrollDelta {
        ScrollDelta::Pixels(point(px(x), px(y)))
    }

    #[test]
    fn continuous_deltas_carry_independent_fractions_and_bound_large_events() {
        let mut s = Scroll::default();
        assert_eq!(s.add(pixels(0.5, -0.25)), None);
        assert_eq!(s.add(pixels(0.5, -0.25)), Some((1, 0)));
        assert_eq!(s.add(pixels(f32::NAN, 10.)), None);
        assert_eq!(s.add(pixels(0., -0.5)), Some((0, -1)));
        assert_eq!(s.add(pixels(-1e7, 1e8)), Some((-4096, 4096)));
        let lines = ScrollDelta::Lines(point(1., -2.));
        assert_eq!(s.add(lines), Some((12, -24)));
        assert_eq!(crown(lines), Some(-2.));
        assert_eq!(crown(pixels(0., 15.)), Some(0.375));
        assert_eq!(crown(pixels(6., 0.)), None);
    }
}
