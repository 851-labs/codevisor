use gpui::{
    Animation, AnimationExt, App, IntoElement, RenderImage, RenderOnce, Styled, Window, canvas,
    div, prelude::*,
};
use std::{sync::Arc, time::Duration};

#[derive(Clone, IntoElement)]
pub(crate) struct Figure {
    pub(super) image: Arc<RenderImage>,
    timeline: Option<Arc<Timeline>>,
}

struct Timeline {
    duration: Duration,
    steps: usize,
    ends: Vec<u64>,
}

impl Timeline {
    fn new(delays: impl Iterator<Item = Duration>) -> Option<Self> {
        let mut total = 0u64;
        let mut shortest = u64::MAX;
        let ends = delays
            .map(|delay| {
                let millis = delay.as_millis().clamp(34, 60_000) as u64;
                shortest = shortest.min(millis);
                total += millis;
                total
            })
            .collect::<Vec<_>>();
        if ends.len() < 2 {
            return None;
        }
        Some(Self {
            duration: Duration::from_millis(total),
            steps: total.div_ceil(shortest) as usize,
            ends,
        })
    }

    fn frame(&self, phase: f32) -> usize {
        let time = (self.duration.as_millis() as f64 * phase as f64).round() as u64;
        self.ends
            .partition_point(|end| *end <= time)
            .min(self.ends.len() - 1)
    }
}

impl Figure {
    pub(super) fn new(image: Arc<RenderImage>) -> Self {
        let timeline = (image.frame_count() > 1)
            .then(|| {
                Timeline::new((0..image.frame_count()).map(|i| Duration::from(image.delay(i))))
            })
            .flatten()
            .map(Arc::new);
        Self { image, timeline }
    }
}

impl RenderOnce for Figure {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let image = self.image;
        let paint = move |index| {
            let image = image.clone();
            canvas(
                |_, _, _| (),
                move |bounds, (), window, _| {
                    let _ =
                        window.paint_image(bounds, bounds, Default::default(), image, index, false);
                },
            )
            .size_full()
        };
        if let Some(timeline) = self.timeline
            && window.is_window_active()
            && !cx.reduce_motion()
        {
            let animation = Animation::new(timeline.duration)
                .repeat_synced()
                .with_steps(timeline.steps);
            div()
                .size_full()
                .with_animation("bot-frames", animation, move |el, phase| {
                    el.child(paint(timeline.frame(phase)))
                })
                .into_any_element()
        } else {
            paint(0).into_any_element()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timeline(ms: &[u64]) -> Option<Timeline> {
        Timeline::new(ms.iter().copied().map(Duration::from_millis))
    }

    #[test]
    fn static_pictures_do_not_schedule_frames() {
        assert!(timeline(&[]).is_none());
        assert!(timeline(&[83]).is_none());
    }

    #[test]
    fn each_timed_image_is_displayed_once_in_a_server_loop() {
        let clock = timeline(&[83; 36]).unwrap();
        assert_eq!(clock.duration, Duration::from_millis(2988));
        assert_eq!(clock.steps, 36);
        for n in 0..clock.steps {
            assert_eq!(clock.frame(n as f32 / clock.steps as f32), n);
        }
    }

    #[test]
    fn a_longer_hold_keeps_the_current_image() {
        let clock = timeline(&[83, 249, 166]).unwrap();
        assert_eq!(
            (0..clock.steps)
                .map(|i| clock.frame(i as f32 / clock.steps as f32))
                .collect::<Vec<_>>(),
            [0, 1, 1, 1, 2, 2]
        );
        assert_eq!(clock.frame(1.), 2);
        assert_eq!(
            timeline(&[0, 0]).unwrap().duration,
            Duration::from_millis(68)
        );
    }
}
