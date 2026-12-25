use super::Time;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(in crate::preview) struct Timing {
    pub duration: Time,
    pub previous: Time,
    pub next: Time,
}

impl Timing {
    pub fn adjacent(self, time: Time, forward: bool) -> Option<Time> {
        let target = if forward { self.next } else { self.previous };
        let valid = if forward {
            time.before(target)
        } else {
            target.before(time)
        };
        (valid && target.before(self.duration)).then_some(target)
    }
}

impl Time {
    pub fn seconds(self) -> f64 {
        self.value.max(0) as f64 / f64::from(self.scale.max(1))
    }

    pub fn label(self) -> String {
        let ticks = i128::from(self.value.max(0)) * 100 / i128::from(self.scale.max(1));
        format!(
            "{}:{:02}.{:02}",
            ticks / 6000,
            ticks / 100 % 60,
            ticks % 100
        )
    }

    pub(in crate::preview) fn before(self, other: Self) -> bool {
        self.scale > 0
            && self.value >= 0
            && other.scale > 0
            && i128::from(self.value) * i128::from(other.scale)
                < i128::from(other.value) * i128::from(self.scale)
    }

    pub(in crate::preview) fn position(self, seconds: f64) -> Option<Self> {
        if !seconds.is_finite() || self.scale <= 0 || self.value <= 0 {
            return None;
        }
        if seconds >= self.seconds() {
            return self.bounded(self);
        }
        let ticks = (seconds.max(0.) * 600_000.).round();
        if ticks >= i64::MAX as f64 {
            return None;
        }
        Self {
            value: ticks as i64,
            scale: 600_000,
        }
        .bounded(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn time(value: i64, scale: i32) -> Time {
        Time { value, scale }
    }

    #[test]
    fn timeline_labels_preserve_hundredths_without_rounding_across_boundaries() {
        assert_eq!(time(59999, 1000).label(), "0:59.99");
        assert_eq!(time(6101, 100).label(), "1:01.01");
        assert_eq!(time(372312, 100).label(), "62:03.12");
        assert_eq!(time(139, 100).label(), "0:01.39");
        assert_eq!(time(0, 100).label(), "0:00.00");
    }

    #[test]
    fn scrubbing_clamps_to_valid_targets_and_rejects_invalid_lengths() {
        let duration = time(3, 2);
        assert_eq!(duration.position(0.25), Some(time(150000, 600000)));
        assert_eq!(duration.position(-0.2).unwrap().seconds(), 0.);
        assert_eq!(duration.position(8.), Some(time(899999, 600000)));
        assert!(duration.position(f64::NAN).is_none());
        assert!(Time::default().position(0.).is_none());
        assert!(time(i64::MAX, 1).position(1e18).is_none());
    }

    #[test]
    fn neighboring_frames_keep_native_timestamps_and_must_move_in_order() {
        let now = time(1001, 30000);
        let mut bounds = Timing {
            duration: time(1, 1),
            previous: time(0, 24000),
            next: time(3012, 48000),
        };
        assert_eq!(bounds.adjacent(now, true), Some(bounds.next));
        assert_eq!(bounds.adjacent(now, false), Some(bounds.previous));
        for invalid in [
            Time::default(),
            time(-1, 30),
            time(2002, 60000),
            bounds.duration,
        ] {
            bounds.previous = invalid;
            bounds.next = invalid;
            assert_eq!(bounds.adjacent(now, false), None);
            assert_eq!(bounds.adjacent(now, true), None);
        }
    }
}
