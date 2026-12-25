use rfb::VncEvent;
use std::time::Duration;
use tokio::time::Instant;

pub(super) struct Refresh {
    last: Instant,
    pending: bool,
}

impl Refresh {
    const FRAME: Duration = Duration::from_millis(33);
    const PROBE: Duration = Duration::from_secs(1);

    pub fn new(now: Instant) -> Self {
        Self {
            last: now,
            pending: false,
        }
    }

    pub fn received(&mut self, event: &VncEvent) {
        self.pending |= matches!(
            event,
            VncEvent::SetResolution(_)
                | VncEvent::DesktopUpdate(_)
                | VncEvent::RawImage(..)
                | VncEvent::JpegImage(..)
                | VncEvent::Copy(..)
                | VncEvent::SetCursor(..)
        );
    }

    pub fn next(&self) -> Instant {
        self.last
            + if self.pending {
                Self::FRAME
            } else {
                Self::PROBE
            }
    }

    pub fn take(&mut self, now: Instant) -> bool {
        if now < self.next() {
            return false;
        }
        self.last = now;
        self.pending = false;
        true
    }
}

#[cfg(test)]
mod tests;
