use gpui::{Bounds, Pixels, Point};
use std::time::Duration;

const SMOOTHING_SECONDS: f32 = 0.05;
const PROJECTION_SECONDS: f32 = 0.2;

#[derive(Clone, Copy)]
pub(super) struct Movement {
    pub frame: Bounds<Pixels>,
    velocity: Point<Pixels>,
    sampled: Duration,
}

impl Movement {
    pub fn sample(frame: Bounds<Pixels>, sampled: Duration, previous: Option<Self>) -> Self {
        let velocity = previous.map_or_else(Point::default, |last| {
            let elapsed = sampled.saturating_sub(last.sampled).as_secs_f32();
            let offset = frame.origin - last.frame.origin;
            (last.velocity * SMOOTHING_SECONDS + offset) / (SMOOTHING_SECONDS + elapsed)
        });
        Self {
            frame,
            velocity,
            sampled,
        }
    }

    pub fn projected_center(&self, released: Duration) -> Point<Pixels> {
        let elapsed = released.saturating_sub(self.sampled).as_secs_f32();
        let projection = PROJECTION_SECONDS * (-elapsed / SMOOTHING_SECONDS).exp();
        self.frame.center() + self.velocity * projection
    }
}
