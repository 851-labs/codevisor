use std::{
    fs,
    time::{Duration, Instant},
};

pub(super) struct Cpu {
    start: Instant,
    frequency: Option<usize>,
    previous: Option<Sample>,
}

#[derive(Clone, Copy)]
struct Sample {
    at: Duration,
    ticks: u64,
}

impl Cpu {
    pub fn new() -> Self {
        Self {
            start: Instant::now(),
            frequency: fs::read("/proc/self/auxv")
                .ok()
                .and_then(|data| clock_ticks(&data)),
            previous: None,
        }
    }

    pub fn sample(&mut self) -> Option<f32> {
        let frequency = self.frequency?;
        let ticks = process_ticks(&fs::read("/proc/self/stat").ok()?)?;
        let current = Sample {
            at: self.start.elapsed(),
            ticks,
        };
        let previous = self.previous.replace(current)?;
        current.percent_since(previous, frequency)
    }
}

impl Sample {
    fn percent_since(&self, previous: Self, frequency: usize) -> Option<f32> {
        let elapsed = self.at.checked_sub(previous.at)?;
        let ticks = self.ticks.checked_sub(previous.ticks)?;
        if elapsed.is_zero() || frequency == 0 {
            return None;
        }
        Some((100. * ticks as f64 / frequency as f64 / elapsed.as_secs_f64()) as f32)
    }
}

fn process_ticks(stat: &[u8]) -> Option<u64> {
    let end = stat.iter().rposition(|&byte| byte == b')')?;
    let fields = std::str::from_utf8(&stat[end + 1..]).ok()?;
    let mut fields = fields.split_ascii_whitespace();
    let user: u64 = fields.nth(11)?.parse().ok()?;
    let system = fields.next()?.parse().ok()?;
    user.checked_add(system)
}

fn clock_ticks(auxv: &[u8]) -> Option<usize> {
    const AT_CLKTCK: usize = 17;
    const WORD: usize = size_of::<usize>();
    let (words, _) = auxv.as_chunks::<WORD>();
    for [key, value] in words.as_chunks::<2>().0 {
        match usize::from_ne_bytes(*key) {
            0 => break,
            AT_CLKTCK => return Some(usize::from_ne_bytes(*value)),
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_partial_entries_and_data_after_the_auxiliary_vector() {
        let auxv = [6_usize, 4096, 17, 250].map(usize::to_ne_bytes).concat();
        for end in 0..auxv.len() {
            assert_eq!(clock_ticks(&auxv[..end]), None);
        }
        let terminated = [0_usize, 0, 17, 250].map(usize::to_ne_bytes).concat();
        assert_eq!(clock_ticks(&terminated), None);
    }

    #[test]
    fn counts_only_own_user_and_system_ticks_at_the_kernel_clock_rate() {
        let auxv = [6_usize, 4096, 17, 250, 0, 0]
            .map(usize::to_ne_bytes)
            .concat();
        let frequency = clock_ticks(&auxv).unwrap();
        let stat = b"12 (name ) spaces) S 1 2 3 4 5 6 7 8 9 10 175 25 99 88";
        let previous = Sample {
            at: Duration::ZERO,
            ticks: 25,
        };
        let current = Sample {
            at: Duration::from_millis(500),
            ticks: process_ticks(stat).unwrap(),
        };
        assert_eq!(current.percent_since(previous, frequency), Some(140.));
        assert_eq!(process_ticks(b"12 (partial) S 1"), None);
    }
}
