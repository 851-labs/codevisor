use libwebrtc::stats::RtcStats;
use std::{collections::VecDeque, time::Instant};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Level {
    pub microphone: f32,
    pub speaker: f32,
}

impl Level {
    pub(super) fn from_stats(stats: Vec<RtcStats>) -> Self {
        let mut level = Self::default();
        for stat in stats {
            match stat {
                RtcStats::MediaSource(m) if m.source.kind == "audio" => {
                    level.microphone = level.microphone.max(m.audio.audio_level as f32)
                }
                RtcStats::InboundRtp(r) if r.stream.kind == "audio" => {
                    level.speaker = level.speaker.max(r.inbound.audio_level as f32)
                }
                _ => {}
            }
        }
        level
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Connecting,
    Listening,
    Speaking,
    Muted,
}

impl Status {
    pub fn title(self) -> &'static str {
        match self {
            Self::Connecting => "Connecting",
            Self::Listening => "Listening",
            Self::Speaking => "Speaking",
            Self::Muted => "Muted",
        }
    }
}

#[derive(Clone)]
pub(super) struct Live {
    pub since: Instant,
    pub recent: VecDeque<Level>,
    quiet: u8,
}

impl Live {
    pub fn new(since: Instant) -> Self {
        Self {
            since,
            recent: VecDeque::with_capacity(36),
            quiet: 6,
        }
    }

    pub fn take(&mut self, level: Level) {
        self.quiet = if level.speaker >= 0.01 {
            0
        } else {
            self.quiet.saturating_add(1)
        };
        if self.recent.len() == 36 {
            self.recent.pop_front();
        }
        self.recent.push_back(level);
    }

    pub fn status(&self, muted: bool) -> Status {
        if self.quiet < 6 {
            Status::Speaking
        } else if muted {
            Status::Muted
        } else {
            Status::Listening
        }
    }

    pub fn loudness(&self, muted: bool) -> f32 {
        let Some(level) = self.recent.back() else {
            return 0.0;
        };
        let heard = match self.status(muted) {
            Status::Speaking => level.speaker,
            Status::Listening => level.microphone,
            _ => 0.0,
        };
        (heard.sqrt() * 1.8).min(1.0)
    }
}

#[derive(Default)]
pub(super) struct Meter {
    start: Option<Instant>,
    from: f32,
    target: f32,
}

impl Meter {
    pub fn set(&mut self, target: f32, now: Instant) {
        if target == self.target {
            return;
        }
        self.from = self.sample(now).0;
        self.target = target;
        self.start = Some(now);
    }

    pub fn sample(&self, now: Instant) -> (f32, bool) {
        let Some(start) = self.start else {
            return (0., false);
        };
        let t = now.saturating_duration_since(start).as_secs_f32() / 0.12;
        if t >= 1. {
            return (self.target, false);
        }
        (
            self.target + (self.from - self.target) * (1. - t).powi(2),
            true,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meter_uses_loudest_audio_in_each_direction_and_ignores_video() {
        let stats = serde_json::from_value(serde_json::json!([
            {"type":"media-source","kind":"audio","audioLevel":0.4},
            {"type":"media-source","kind":"audio","audioLevel":0.1},
            {"type":"inbound-rtp","kind":"audio","audioLevel":0.2},
            {"type":"inbound-rtp","kind":"video","audioLevel":1.0},
            {"type":"inbound-rtp","kind":"audio","audioLevel":0.05}
        ]))
        .unwrap();
        assert_eq!(
            Level::from_stats(stats),
            Level {
                microphone: 0.4,
                speaker: 0.2
            }
        );
    }

    #[test]
    fn level_animation_continues_from_its_current_height_and_stops() {
        use std::time::Duration;
        let mut meter = Meter::default();
        let start = Instant::now();
        meter.set(1., start);
        let next = start + Duration::from_millis(60);
        let halfway = meter.sample(next);
        assert!(halfway.0 > 0.5 && halfway.0 < 1.0);
        meter.set(0., next);
        assert_eq!(meter.sample(next), halfway);
        assert_eq!(meter.sample(next + Duration::from_millis(120)), (0., false));
    }

    #[test]
    fn speaking_overrides_mute_until_six_quiet_samples() {
        let mut live = Live::new(Instant::now());
        live.take(Level {
            microphone: 0.25,
            speaker: 0.009,
        });
        assert_eq!(live.status(false), Status::Listening);
        assert_eq!(live.loudness(false), 0.9);
        assert_eq!(live.loudness(true), 0.0);
        live.take(Level {
            microphone: 0.0,
            speaker: 0.01,
        });
        assert_eq!(live.status(true), Status::Speaking);
        assert!(live.loudness(true) > 0.0);
        for _ in 0..5 {
            live.take(Level::default());
        }
        assert_eq!(live.status(true), Status::Speaking);
        live.take(Level::default());
        assert_eq!(live.status(true), Status::Muted);
        for n in 1..=40 {
            live.take(Level {
                microphone: n as f32 / 100.,
                speaker: 0.0,
            });
        }
        assert_eq!(live.recent.len(), 36);
        assert_eq!(live.recent.front().unwrap().microphone, 0.05);
        assert_eq!(live.loudness(false), 1.0);
    }
}
