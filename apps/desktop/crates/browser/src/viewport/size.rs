#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Dimensions {
    pub width: u16,
    pub height: u16,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Fit {
    pub width: u16,
    pub height: u16,
    pub zoom: f64,
}

impl Dimensions {
    pub const PHONE: Self = Self {
        width: 390,
        height: 844,
    };
    pub const TABLET: Self = Self {
        width: 820,
        height: 1180,
    };
    pub const RESPONSIVE: Self = Self {
        width: 1024,
        height: 768,
    };
    pub const DESKTOP: Self = Self {
        width: 1440,
        height: 900,
    };

    pub fn read(width: &str, height: &str) -> Option<Self> {
        fn edge(value: &str) -> Option<u16> {
            let text = value.trim();
            if !text.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            text.parse().ok().filter(|v| (1..=10_000).contains(v))
        }
        Some(Self {
            width: edge(width)?,
            height: edge(height)?,
        })
    }

    pub fn rotated(self) -> Self {
        Self {
            width: self.height,
            height: self.width,
        }
    }

    pub fn fit(self, width: f32, height: f32, pixels_per_css: f32) -> Option<Fit> {
        if !pixels_per_css.is_finite() || pixels_per_css <= 0. {
            return None;
        }
        let density = f64::from(pixels_per_css);
        let w = f64::from(self.width) * density;
        let h = f64::from(self.height) * density;
        let room_w = f64::from(width.floor());
        let room_h = f64::from(height.floor());
        if !room_w.is_finite() || !room_h.is_finite() || room_w < 1. || room_h < 1. {
            return None;
        }
        let limit = (room_w.min(u16::MAX.into()) / w)
            .min(room_h.min(u16::MAX.into()) / h)
            .min(1.);
        if limit < 0.1 {
            return None;
        }
        let long = w.max(h);
        let max = (long * limit).round() as u16;
        let min = ((long * limit * 0.94).ceil() as u16).max(max.saturating_sub(64));
        let mut best = None;
        let mut error = f64::INFINITY;
        for extent in (min.min(max)..=max).rev() {
            let scale = (f64::from(extent) / long).clamp(0.1, limit);
            let x = (w * scale).round().max(1.);
            let y = (h * scale).round().max(1.);
            let zoom = native_zoom((x / w).min(y / h));
            let drift = (x / zoom - w).abs().max((y / zoom - h).abs()) / density;
            if drift < error {
                error = drift;
                best = Some(Fit {
                    width: x as u16,
                    height: y as u16,
                    zoom,
                });
                if drift < 0.05 {
                    break;
                }
            }
        }
        best.filter(|_| error < 0.5)
    }
}

fn native_zoom(limit: f64) -> f64 {
    let factor = limit as f32;
    let rounded_down = if f64::from(factor) > limit {
        factor.next_down()
    } else {
        factor
    };
    f64::from(rounded_down).clamp(0.1, 1.)
}

#[cfg(test)]
mod tests;
