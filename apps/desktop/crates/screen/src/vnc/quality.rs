use crate::{metrics::Rate, session::Updates};
use rfb::VncEncoding as Encoding;
use std::time::Duration;
use tokio::time::Instant;

const ENCODINGS: [Encoding; 8] = [
    Encoding::Tight,
    Encoding::Zrle,
    Encoding::CopyRect,
    Encoding::Raw,
    Encoding::DesktopSizePseudo,
    Encoding::CursorPseudo,
    Encoding::ExtendedDesktopSizePseudo,
    Encoding::LastRectPseudo,
];

pub(super) fn encodings(local_pointer: bool) -> impl Iterator<Item = Encoding> + Clone {
    ENCODINGS
        .into_iter()
        .filter(move |&e| local_pointer || e != Encoding::CursorPseudo)
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) enum Level {
    #[default]
    Lossless,
    Jpeg8,
    Jpeg4,
}

impl Level {
    fn adapt(self, bps: f64) -> Self {
        match self {
            _ if bps > 24_000_000. => Self::Lossless,
            _ if bps < 2_000_000. => Self::Jpeg4,
            Self::Lossless if bps < 16_000_000. => Self::Jpeg8,
            Self::Jpeg4 if bps > 3_000_000. => Self::Jpeg8,
            _ => self,
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Lossless => "Lossless",
            Self::Jpeg8 => "JPEG 8",
            Self::Jpeg4 => "JPEG 4",
        }
    }

    pub fn encodings(self, local_pointer: bool) -> Vec<u8> {
        let quality = match self {
            Self::Lossless => None,
            Self::Jpeg8 => Some(-32 + 8),
            Self::Jpeg4 => Some(-32 + 4),
        };
        let allowed = encodings(local_pointer);
        let count = allowed.clone().count() + usize::from(quality.is_some());
        let mut payload = vec![2, 0];
        payload.extend((count as u16).to_be_bytes());
        for id in allowed.map(|e| e as i32).chain(quality) {
            payload.extend(id.to_be_bytes());
        }
        payload
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Estimate {
    pub level: Level,
    pub bps: Option<f64>,
    pub bytes: u64,
}

#[derive(Default)]
pub(super) struct Traffic {
    estimate: Estimate,
    in_update: bool,
    blocked_bytes: usize,
    blocked_wait: Duration,
    samples: usize,
    pending_bytes: usize,
    pending_wait: Duration,
}

impl Traffic {
    const MIN_BYTES: usize = 64 * 1024;

    pub fn received(&mut self, bytes: usize, wait: Duration) {
        self.estimate.bytes += bytes as u64;
        let timed = self.in_update;
        self.in_update = true;
        if !timed || wait < Duration::from_millis(1) {
            return;
        }
        self.blocked_bytes += bytes;
        self.blocked_wait += wait;
    }

    fn finish_update(&mut self) {
        let bytes = std::mem::take(&mut self.blocked_bytes);
        let wait = std::mem::take(&mut self.blocked_wait);
        if bytes < 4096 {
            return;
        }
        self.pending_bytes += bytes;
        self.pending_wait += wait;
        if self.pending_bytes < Self::MIN_BYTES {
            return;
        }
        let bytes = std::mem::take(&mut self.pending_bytes);
        let seconds = std::mem::take(&mut self.pending_wait).as_secs_f64();
        let sample = bytes as f64 * 8. / seconds;
        let bps = self
            .estimate
            .bps
            .map_or(sample, |old| old + 0.3 * (sample - old));
        self.estimate.bps = Some(bps);
        self.samples += bytes / Self::MIN_BYTES;
        if self.samples >= 3 {
            self.estimate.level = self.estimate.level.adapt(bps);
        }
    }

    pub fn snapshot(&mut self, presented: bool) -> Estimate {
        if presented {
            self.in_update = false;
            self.finish_update();
        }
        self.estimate
    }
}

pub(super) struct Reporter {
    pub level: Level,
    published: u64,
    measured: Instant,
    rate: Rate,
    updates: Rate,
}

impl Reporter {
    pub fn new() -> Self {
        Self {
            level: Level::Lossless,
            published: 0,
            measured: Instant::now(),
            rate: Rate::new(),
            updates: Rate::new(),
        }
    }

    pub fn observe(&mut self, stats: Estimate, published: bool, updates: &Updates) -> bool {
        self.published += u64::from(published);
        let changed = self.level != stats.level;
        if !changed && self.measured.elapsed() < Duration::from_secs(1) {
            return false;
        }
        self.measured = Instant::now();
        self.level = stats.level;
        updates.send_modify(|s| {
            if let (Some(speed), Some(hz)) = (
                self.rate.sample(stats.bytes),
                self.updates.sample(self.published),
            ) {
                s.metrics.bps = speed * 8.;
                s.metrics.updates = Some(hz);
                s.metrics.bytes_per_update = (hz > 0.).then(|| speed / hz);
            }
            s.metrics.link_bps = stats.bps;
            s.metrics.format = self.level.description();
        });
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_waits_for_meaningful_reads_and_ignores_idle_and_buffered_time() {
        let mut traffic = Traffic::default();
        let sample = Traffic::MIN_BYTES;
        for _ in 0..5 {
            traffic.received(sample, Duration::from_secs(8));
            traffic.received(sample, Duration::from_micros(900));
            traffic.received(300, Duration::from_millis(3));
            assert_eq!(traffic.snapshot(true).bps, None);
        }
        for i in 1..=3 {
            traffic.received(20, Duration::from_secs(1));
            for _ in 0..4 {
                traffic.received(sample / 4, Duration::from_millis(20));
            }
            let stats = traffic.snapshot(true);
            assert_eq!(stats.bps, Some(6_553_600.));
            assert_eq!(
                stats.level,
                if i < 3 { Level::Lossless } else { Level::Jpeg8 }
            );
        }
        traffic.received(20, Duration::ZERO);
        traffic.received(sample, Duration::from_millis(4));
        let fast = traffic.snapshot(true);
        assert_eq!(fast.level, Level::Lossless);
        assert!(fast.bps.unwrap() < 50_000_000.);
    }

    #[test]
    fn slow_fragmented_reads_count_together_when_the_update_is_large_enough() {
        let mut traffic = Traffic::default();
        traffic.received(1, Duration::from_secs(2));
        for _ in 0..192 {
            traffic.received(1024, Duration::from_millis(8));
        }
        assert!(traffic.snapshot(false).bps.is_none());
        let stats = traffic.snapshot(true);
        assert_eq!(stats.level, Level::Jpeg4);
        assert_eq!(stats.bps, Some(1_024_000.));
    }

    #[test]
    fn quality_uses_distinct_downgrade_and_recovery_thresholds() {
        assert_eq!(Level::Lossless.adapt(16e6), Level::Lossless);
        assert_eq!(Level::Jpeg8.adapt(24e6), Level::Jpeg8);
        assert_eq!(Level::Jpeg8.adapt(25e6), Level::Lossless);
        assert_eq!(Level::Lossless.adapt(1.9e6), Level::Jpeg4);
        assert_eq!(Level::Jpeg4.adapt(3e6), Level::Jpeg4);
        assert_eq!(Level::Jpeg4.adapt(3.1e6), Level::Jpeg8);
    }

    #[test]
    fn set_encodings_preserves_every_negotiated_capability() {
        let lossless = Level::Lossless.encodings(false);
        assert_eq!(&lossless[..4], &[2, 0, 0, 7]);
        for (level, code) in [(Level::Jpeg8, -24_i32), (Level::Jpeg4, -28)] {
            let encoded = level.encodings(false);
            assert_eq!(&encoded[..4], &[2, 0, 0, 8]);
            assert_eq!(&encoded[4..32], &lossless[4..]);
            assert_eq!(&encoded[32..], &code.to_be_bytes());
            let controlling = level.encodings(true);
            assert_eq!(&controlling[..4], &[2, 0, 0, 9]);
            assert_eq!(&controlling[36..], &code.to_be_bytes());
            let cursor = (Encoding::CursorPseudo as i32).to_be_bytes();
            assert!(controlling[4..].as_chunks::<4>().0.contains(&cursor));
            assert!(!encoded[4..].as_chunks::<4>().0.contains(&cursor));
        }
    }
}
