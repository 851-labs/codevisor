//! One consumer, paced by the output device. RTP timestamps count samples, not packets.
//! Keep the next 240 ms at most. Arrival order never advances the playout clock.
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(super) const RATE: u32 = 48_000;
pub(super) const FRAME: usize = 960;
const HOLD: Duration = Duration::from_millis(80);
const HORIZON: i32 = 12 * FRAME as i32;
const MAX_SAMPLES: usize = 6 * FRAME;

enum Clock {
    Idle,
    Quiet {
        resume: u32,
    },
    Filling {
        first: u32,
        start: Instant,
        floor: u32,
    },
    Playing {
        next: u32,
        gaps: u8,
    },
}

pub(super) struct Playout {
    clock: Clock,
    packets: Vec<(u32, Arc<[u8]>)>,
    decoder: opus::Decoder,
    decoded: [i16; MAX_SAMPLES],
    pending: std::ops::Range<usize>,
}

impl Playout {
    pub fn new() -> opus::Result<Self> {
        Ok(Self {
            clock: Clock::Idle,
            packets: Vec::with_capacity(24),
            decoder: opus::Decoder::new(RATE, opus::Channels::Mono)?,
            decoded: [0; MAX_SAMPLES],
            pending: 0..0,
        })
    }

    pub fn insert(&mut self, at: Instant, stamp: u32, packet: Arc<[u8]>) {
        if packet.is_empty()
            || packet.len() > 1500
            || self.decoder.get_nb_samples(&packet).is_err()
            || self.packets.iter().any(|p| p.0 == stamp)
        {
            return;
        }
        match &mut self.clock {
            Clock::Quiet { resume } if (stamp.wrapping_sub(*resume) as i32) < 0 => return,
            Clock::Idle | Clock::Quiet { .. } => {
                let floor = match self.clock {
                    Clock::Quiet { resume } => resume,
                    _ => stamp.wrapping_sub(HORIZON as u32),
                };
                self.clock = Clock::Filling {
                    first: stamp,
                    floor,
                    start: at + HOLD,
                }
            }
            Clock::Filling { first, floor, .. } => {
                if (stamp.wrapping_sub(*floor) as i32) < 0 {
                    return;
                }
                let delta = stamp.wrapping_sub(*first) as i32;
                if !(-HORIZON..HORIZON).contains(&delta) {
                    return;
                }
                if delta < 0 {
                    *first = stamp;
                }
            }
            Clock::Playing { next, .. } => {
                if !(0..HORIZON).contains(&(stamp.wrapping_sub(*next) as i32)) {
                    return;
                }
            }
        }
        if self.packets.len() < 24 {
            self.packets.push((stamp, packet));
        }
    }

    fn take(&mut self, stamp: u32) -> Option<Arc<[u8]>> {
        let index = self.packets.iter().position(|p| p.0 == stamp)?;
        Some(self.packets.swap_remove(index).1)
    }

    fn decode(&mut self, next: u32, gaps: u8) {
        let packet = self.take(next);
        let good = packet.and_then(|p| self.decoder.decode(&p, &mut self.decoded, false).ok());
        let (count, gaps) = if let Some(n) = good {
            (n, 0)
        } else if gaps < 3 {
            // Borrow the following packet's redundant frame when available. For a burst
            // request Opus prediction, then stop extrapolating after 60 ms.
            let after = next.wrapping_add(FRAME as u32);
            let fec = self.packets.iter().find(|p| p.0 == after);
            let data = fec.map_or(&[][..], |p| p.1.as_ref());
            if self
                .decoder
                .decode(data, &mut self.decoded[..FRAME], fec.is_some())
                .is_err()
            {
                self.decoded[..FRAME].fill(0);
            }
            (FRAME, gaps + 1)
        } else {
            self.decoded[..FRAME].fill(0);
            if self.packets.is_empty() {
                self.clock = Clock::Quiet {
                    resume: next.wrapping_add(FRAME as u32),
                };
                let _ = self.decoder.reset_state();
                return;
            }
            (FRAME, gaps)
        };
        self.pending = 0..count;
        let next = next.wrapping_add(count as u32);
        self.packets.retain(|p| p.0.wrapping_sub(next) as i32 >= 0);
        self.clock = Clock::Playing { next, gaps };
    }

    pub fn render(&mut self, now: Instant, mut out: &mut [i16]) {
        while !out.is_empty() {
            if self.pending.is_empty() {
                match self.clock {
                    Clock::Filling { first, start, .. } if now >= start => self.decode(first, 0),
                    Clock::Playing { next, gaps } => self.decode(next, gaps),
                    _ => {
                        out.fill(0);
                        return;
                    }
                }
                if self.pending.is_empty() {
                    out.fill(0);
                    return;
                }
            }
            let n = out.len().min(self.pending.len());
            let (dst, rest) = out.split_at_mut(n);
            dst.copy_from_slice(&self.decoded[self.pending.start..self.pending.start + n]);
            self.pending.start += n;
            out = rest;
        }
    }
}
