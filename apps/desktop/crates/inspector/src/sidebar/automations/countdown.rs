use chrono::{DateTime, TimeDelta, Utc};

const DAY: i64 = 24 * 60;

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Countdown(i64);

impl Countdown {
    pub fn until(due: DateTime<Utc>, now: DateTime<Utc>) -> Self {
        let remaining = due - now;
        let minutes = remaining.num_minutes();
        let partial = remaining > TimeDelta::minutes(minutes);
        Self((minutes + i64::from(partial)).max(0))
    }

    pub fn text(self) -> String {
        self.phrase("Now", "In", "hr", "min")
    }

    pub fn next_change(due: DateTime<Utc>, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let minutes = Self::until(due, now).0;
        if minutes == 0 {
            return None;
        }
        let threshold = if minutes >= DAY {
            minutes / DAY * DAY
        } else {
            minutes
        };
        Some(due - TimeDelta::minutes(threshold - 1))
    }

    pub fn spoken(self) -> String {
        self.phrase("now", "in", "hour", "minute")
    }

    fn phrase(self, now: &str, prefix: &str, hour: &str, minute: &str) -> String {
        let minutes = self.0;
        let count = |n, unit| format!("{n} {unit}{}", if n == 1 { "" } else { "s" });
        let duration = match minutes {
            0 => return now.to_owned(),
            1..60 => count(minutes, minute),
            DAY.. => count(minutes / DAY, "day"),
            _ if minutes % 60 == 0 => count(minutes / 60, hour),
            _ => format!(
                "{} {}",
                count(minutes / 60, hour),
                count(minutes % 60, minute)
            ),
        };
        format!("{prefix} {duration}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_deadlines_follow_visible_changes_through_day_rollover_and_expiry() {
        let now = DateTime::<Utc>::UNIX_EPOCH;
        for (minutes, delay) in [(1, 1), (61, 1), (1440, 1), (1500, 61), (3000, 121)] {
            let due = now + TimeDelta::minutes(minutes);
            assert_eq!(
                Countdown::next_change(due, now),
                Some(now + TimeDelta::minutes(delay))
            );
        }
        assert_eq!(Countdown::next_change(now, now), None);
    }

    #[test]
    fn one_shot_times_round_up_before_switching_units() {
        let now = DateTime::<Utc>::UNIX_EPOCH;
        for (millis, text) in [
            (-1, "Now"),
            (0, "Now"),
            (1, "In 1 min"),
            (60_000, "In 1 min"),
            (60_001, "In 2 mins"),
            (3_599_999, "In 1 hr"),
            (3_600_001, "In 1 hr 1 min"),
            (10_740_000, "In 2 hrs 59 mins"),
            (86_399_999, "In 1 day"),
            (176_400_000, "In 2 days"),
        ] {
            let due = now + TimeDelta::milliseconds(millis);
            assert_eq!(Countdown::until(due, now).text(), text, "{millis}");
        }
        let due = now + TimeDelta::minutes(179);
        assert_eq!(Countdown::until(due, now).spoken(), "in 2 hours 59 minutes");
    }
}
