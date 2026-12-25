use crate::session::Access;
use std::time::Duration;
use tokio::time::Instant;

#[derive(Default)]
pub(super) struct Lease {
    pub granted: bool,
    requested: Option<Instant>,
    cancelled: usize,
}

impl Lease {
    pub fn set(&mut self, wanted: bool, negotiated: bool, now: Instant) -> Option<Access> {
        if !wanted {
            self.release();
            return Some(Access::Viewing);
        }
        if self.granted || self.requested.is_some() {
            return None;
        }
        if negotiated {
            self.requested = Some(now);
            Some(Access::Requesting)
        } else {
            self.granted = true;
            Some(Access::Granted)
        }
    }

    pub fn grant(&mut self) -> bool {
        if self.cancelled != 0 {
            self.cancelled -= 1;
            return false;
        }
        if self.requested.take().is_none() {
            return false;
        }
        self.granted = true;
        true
    }

    pub fn release(&mut self) {
        self.granted = false;
        if self.requested.take().is_some() {
            self.cancelled += 1;
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.requested.map(|sent| sent + Duration::from_secs(3))
    }

    pub fn expire(&mut self, now: Instant) -> bool {
        if self.deadline().is_some_and(|deadline| now >= deadline) {
            self.release();
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delayed_grants_are_matched_in_order_even_after_blur_and_timeout() {
        let mut lease = Lease::default();
        let now = Instant::now();
        assert!(matches!(
            lease.set(true, true, now),
            Some(Access::Requesting)
        ));
        assert!(lease.set(true, true, now).is_none());
        lease.set(false, true, now);
        lease.set(true, true, now);
        assert!(!lease.expire(now + Duration::from_millis(2999)));
        let later = now + Duration::from_secs(3);
        assert!(lease.expire(later));
        lease.set(true, true, later);
        assert!(!lease.grant());
        assert!(!lease.grant());
        assert!(!lease.granted);
        assert!(lease.grant());
        assert!(lease.granted);
        lease.release();
        assert!(!lease.grant());
        assert!(!lease.granted);
    }

    #[test]
    fn servers_without_lease_support_do_not_wait_for_a_grant() {
        let mut lease = Lease::default();
        let now = Instant::now();
        assert!(matches!(lease.set(true, false, now), Some(Access::Granted)));
        assert!(lease.granted);
        assert!(matches!(
            lease.set(false, false, now),
            Some(Access::Viewing)
        ));
        assert!(!lease.granted);
    }
}
