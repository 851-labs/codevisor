use std::{
    collections::VecDeque,
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone, Default)]
pub(crate) struct Metrics {
    pub route: &'static str,
    pub format: &'static str,
    pub bps: f64,
    pub fps: Option<f64>,
    pub updates: Option<f64>,
    pub bytes_per_update: Option<f64>,
    pub link_bps: Option<f64>,
    pub rtt: Option<Duration>,
    pub desktop: Option<(u16, u16)>,
    pub loss: f64,
    pub nacks: u64,
    pub skipped: u64,
    pub recovered: u64,
    pub received: u64,
    pub requests: u64,
    pub connected_in: Duration,
    pub timeline: Arc<[Stage]>,
}

pub(crate) struct Stage {
    pub name: &'static str,
    pub median: f64,
    pub p95: f64,
    pub count: usize,
}

impl Stage {
    pub fn from_durations(
        name: &'static str,
        samples: impl Iterator<Item = Duration>,
    ) -> Option<Self> {
        let mut times: Vec<_> = samples.collect();
        let count = times.len();
        if count == 0 {
            return None;
        }
        times.sort_unstable();
        let milliseconds = |percent: usize| times[count * percent / 100].as_secs_f64() * 1000.;
        Some(Self {
            name,
            count,
            median: milliseconds(50),
            p95: milliseconds(95),
        })
    }
}

impl Metrics {
    pub fn native(&mut self, stats: codevisor_media::Stats, direct: bool) {
        self.route = if direct { "Direct" } else { "Codevisor Relay" };
        self.loss = stats.loss_rate * 100.;
        self.nacks = stats.nacks_sent;
        self.rtt = Some(stats.rtt);
        self.skipped = stats.frames_skipped;
        self.recovered = stats.fec_recoveries;
        self.received = stats.frames_received;
        self.requests = stats.refresh_requests_sent;
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Decoded {
    pub stages: [Duration; 7],
    pub at: Instant,
}

pub(crate) struct Paint(Option<[Duration; 9]>);

impl Paint {
    pub fn new(decoded: Option<Decoded>, delivered: Instant, painted: Instant) -> Self {
        Self(decoded.map(|frame| {
            let mut row = [Duration::ZERO; 9];
            row[..7].copy_from_slice(&frame.stages);
            row[7] = delivered.saturating_duration_since(frame.at);
            row[8] = painted.saturating_duration_since(delivered);
            row
        }))
    }
}

#[derive(Default)]
pub(crate) struct Timeline {
    pub presented: u64,
    recent: VecDeque<[Duration; 9]>,
    changed: bool,
}

impl Timeline {
    const WINDOW: usize = 600;

    pub fn record(&mut self, paint: Paint) {
        self.presented += 1;
        let Some(row) = paint.0 else { return };
        if self.recent.len() == Self::WINDOW {
            self.recent.pop_front();
        }
        self.recent.push_back(row);
        self.changed = true;
    }

    pub fn sample(&mut self) -> Option<Arc<[Stage]>> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        let names = [
            "Capture",
            "Host queue",
            "Encode",
            "Hand-off",
            "Network",
            "Assemble",
            "Decode",
            "Deliver",
            "Render queue",
        ];
        Some(
            names
                .into_iter()
                .enumerate()
                .filter_map(|(i, name)| {
                    Stage::from_durations(name, self.recent.iter().map(|t| t[i]))
                })
                .collect(),
        )
    }
}

pub(crate) struct Rate {
    previous: Instant,
    count: u64,
}

impl Rate {
    pub fn new() -> Self {
        Self {
            previous: Instant::now(),
            count: 0,
        }
    }

    pub fn sample(&mut self, total: u64) -> Option<f64> {
        self.at(Instant::now(), total)
    }

    fn at(&mut self, now: Instant, total: u64) -> Option<f64> {
        let dt = now.duration_since(self.previous).as_secs_f64();
        if dt < 0.5 {
            return None;
        }
        let rate = total.saturating_sub(self.count) as f64 / dt;
        self.previous = now;
        self.count = total;
        Some(rate)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_only_the_increment_between_two_real_samples() {
        let mut meter = Rate::new();
        let start = meter.previous;
        assert_eq!(meter.at(start, 123), None);
        assert_eq!(meter.at(start + Duration::from_secs(2), 150), Some(75.));
        assert_eq!(meter.at(start + Duration::from_millis(2100), 155), None);
        assert_eq!(meter.at(start + Duration::from_secs(3), 190), Some(40.));
        assert_eq!(meter.at(start + Duration::from_secs(4), 190), Some(0.));
        assert_eq!(meter.at(start + Duration::from_secs(5), 0), Some(0.));
    }

    #[test]
    fn timeline_only_counts_painted_pictures_and_limits_samples_to_the_last_six_hundred() {
        let now = Instant::now();
        let ms = Duration::from_millis;
        let mut timeline = Timeline::default();
        timeline.record(Paint::new(None, now, now));
        assert!(timeline.sample().is_none());
        for delay in [ms(90), ms(3)] {
            let decoded = Decoded {
                at: now,
                stages: [delay; 7],
            };
            for _ in 0..600 {
                timeline.record(Paint::new(Some(decoded), now + ms(2), now + ms(6)));
            }
        }
        let sample = timeline.sample().unwrap();
        assert_eq!(timeline.presented, 1201);
        assert_eq!(sample[0].count, 600);
        assert_eq!(sample[6].p95, 3.);
        assert_eq!(sample[7].median, 2.);
        assert_eq!(sample[8].median, 4.);
        assert!(timeline.sample().is_none());
    }

    #[test]
    fn timeline_percentiles_match_the_viewer_order_statistics() {
        let s = Stage::from_durations("Decode", (0..100).rev().map(Duration::from_millis)).unwrap();
        assert_eq!(s.count, 100);
        assert_eq!(s.median, 50.);
        assert_eq!(s.p95, 95.);
        assert!(Stage::from_durations("", std::iter::empty()).is_none());
    }
}
