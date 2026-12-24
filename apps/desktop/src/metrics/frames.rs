use std::{collections::VecDeque, time::Duration};

const HISTORY: usize = 90;
const VISIBLE: usize = 60;
const SMOOTHING: usize = 12;
const PUBLICATION_INTERVAL: Duration = Duration::from_millis(250);
const FPS_WINDOW: Duration = Duration::from_secs(1);
const PAUSE: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(super) struct Frames {
    timestamps: VecDeque<Duration>,
    intervals: VecDeque<Duration>,
    published: Option<Duration>,
}

#[derive(Default)]
pub(super) struct Readout {
    pub fps: f64,
    pub milliseconds: f64,
    pub bars: Vec<f32>,
}

impl Frames {
    pub fn record(&mut self, now: Duration) -> Option<Readout> {
        if let Some(&previous) = self.timestamps.back() {
            let interval = now.checked_sub(previous)?;
            if interval.is_zero() {
                return None;
            }
            if interval < PAUSE {
                self.intervals.push_back(interval);
                if self.intervals.len() > HISTORY {
                    self.intervals.pop_front();
                }
            }
        }

        self.timestamps.push_back(now);
        while self
            .timestamps
            .front()
            .is_some_and(|&at| now - at > FPS_WINDOW)
        {
            self.timestamps.pop_front();
        }
        if self
            .published
            .is_some_and(|at| now - at < PUBLICATION_INTERVAL)
        {
            return None;
        }
        self.published = Some(now);
        Some(self.readout(now))
    }

    fn readout(&self, now: Duration) -> Readout {
        let elapsed = now - self.timestamps.front().copied().unwrap_or(now);
        let fps = if elapsed.is_zero() {
            0.
        } else {
            (self.timestamps.len() - 1) as f64 / elapsed.as_secs_f64()
        };
        let count = self.intervals.len().min(SMOOTHING);
        let sum: Duration = self.intervals.iter().rev().take(count).sum();
        let milliseconds = sum.as_secs_f64() * 1000. / count.max(1) as f64;
        let bars = self
            .intervals
            .iter()
            .skip(self.intervals.len().saturating_sub(VISIBLE))
            .map(|interval| (interval.as_secs_f64() * 1000.) as f32)
            .collect();
        Readout {
            fps,
            milliseconds,
            bars,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishes_at_quarter_seconds_and_counts_intervals_in_the_last_second() {
        let mut frames = Frames::default();
        let ms = Duration::from_millis;
        assert_eq!(frames.record(ms(0)).unwrap().fps, 0.);
        assert!(frames.record(ms(249)).is_none());
        assert!(frames.record(ms(249)).is_none());
        assert_eq!(frames.record(ms(250)).unwrap().fps, 8.);
        for at in (260..1250).step_by(10) {
            frames.record(ms(at));
        }
        let reading = frames.record(ms(1250)).unwrap();
        assert_eq!(reading.fps, 100.);
        assert_eq!(reading.milliseconds, 10.);
        assert_eq!(reading.bars, vec![10.; 60]);
    }

    #[test]
    fn separates_smoothed_latency_from_graph_history_and_excludes_pauses() {
        let mut frames = Frames::default();
        frames.record(Duration::ZERO);
        frames.record(Duration::from_millis(100));
        for at in (115..280).step_by(15) {
            frames.record(Duration::from_millis(at));
        }
        frames.record(Duration::from_millis(280));
        let reading = frames.record(Duration::from_millis(2280)).unwrap();
        assert_eq!(reading.fps, 0.);
        assert_eq!(reading.milliseconds, 15.);
        assert_eq!(reading.bars.len(), 13);
        assert_eq!(reading.bars[0], 100.);
        assert_eq!(reading.bars[12], 15.);
    }
}
