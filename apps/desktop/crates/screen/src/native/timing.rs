use crate::metrics::Decoded;
use codevisor_media::ReceivedFrame;
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
pub(super) struct Timing {
    host: [Duration; 4],
    first_packet: Instant,
    received: Instant,
}

impl Timing {
    pub fn read(frame: &ReceivedFrame) -> Option<Self> {
        let meta = &frame.meta;
        if meta.len() < 46 || meta[1] & 2 != 0 {
            return None;
        }
        let host = std::array::from_fn(|i| {
            let start = 30 + 4 * i;
            let us = u32::from_be_bytes(meta[start..start + 4].try_into().unwrap());
            Duration::from_micros(us.into())
        });
        Some(Self {
            host,
            first_packet: frame.first_packet_at,
            received: frame.completed_at,
        })
    }

    pub fn merge(&mut self, next: Self) {
        if next.host.iter().sum::<Duration>() > self.host.iter().sum::<Duration>() {
            self.host = next.host;
            self.first_packet = next.first_packet;
        }
        self.received = self.received.min(next.received);
    }

    fn stages(self, now: Instant, rtt: Duration) -> [Duration; 7] {
        let [capture, queue, encode, handoff] = self.host;
        let assemble = self.received.saturating_duration_since(self.first_packet);
        let decode = now.saturating_duration_since(self.received);
        [capture, queue, encode, handoff, rtt / 2, assemble, decode]
    }
    pub fn decoded(self, rtt: Duration) -> Decoded {
        let at = Instant::now();
        Decoded {
            stages: self.stages(at, rtt),
            at,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_uses_the_slowest_host_tile_and_earliest_completed_receive() {
        let ms = Duration::from_millis;
        let t = Instant::now();
        let mut first = Timing {
            host: [ms(1); 4],
            first_packet: t,
            received: t + ms(3),
        };
        let second = Timing {
            host: [ms(1), ms(0), ms(5), ms(1)],
            first_packet: t + ms(1),
            received: t + ms(6),
        };
        first.merge(second);
        assert_eq!(
            first.stages(t + ms(8), ms(20)),
            [ms(1), ms(0), ms(5), ms(1), ms(10), ms(2), ms(5)]
        );
        assert_eq!(first.decoded(ms(20)).stages[2], ms(5));
    }
}
