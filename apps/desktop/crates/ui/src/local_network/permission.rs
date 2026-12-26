use std::time::{Duration, Instant};

pub(super) const SETTLE: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Reading {
    Denied,
    Allowed,
    Unavailable,
}

#[derive(Default)]
pub(super) struct Decision {
    deadline: Option<Instant>,
}

impl Decision {
    pub fn observe(&mut self, reading: Reading, now: Instant) -> Option<Instant> {
        if reading == Reading::Denied {
            self.deadline.get_or_insert(now + SETTLE);
        } else {
            self.deadline = None;
        }
        self.deadline
    }

    pub fn blocked(&self, now: Instant) -> bool {
        self.deadline.is_some_and(|time| time <= now)
    }
}
