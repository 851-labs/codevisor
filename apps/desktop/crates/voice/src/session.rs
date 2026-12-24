use crate::{Level, Status, levels::Live};
use anyhow::{Result, bail};
use std::time::{Duration, Instant};

const CONNECTION_LIMIT: Duration = Duration::from_secs(10);
const NOT_CONNECTED: &str =
    "Couldn't connect to OpenAI. Check your internet connection, then try again.";
pub(super) const LOST: &str = "The call's connection was lost.";

pub(super) enum Event {
    Connected,
    Disconnected,
    Failed,
    Closed(Option<&'static str>),
}

#[derive(Clone)]
pub(super) enum Session {
    Connecting,
    Live(Live),
    Reconnecting { since: Instant, deadline: Instant },
}

impl Session {
    pub fn since(&self) -> Option<Instant> {
        match self {
            Self::Connecting => None,
            Self::Live(live) => Some(live.since),
            Self::Reconnecting { since, .. } => Some(*since),
        }
    }

    pub fn status(&self, muted: bool) -> Status {
        match self {
            Self::Live(live) => live.status(muted),
            _ => Status::Connecting,
        }
    }

    pub fn loudness(&self, muted: bool) -> f32 {
        match self {
            Self::Live(live) => live.loudness(muted),
            _ => 0.,
        }
    }

    pub fn take(&mut self, level: Level) {
        if let Self::Live(live) = self {
            live.take(level);
        }
    }

    pub fn check_timeout(&self, started: Instant, now: Instant) -> Result<()> {
        match self {
            Self::Connecting if now >= started + CONNECTION_LIMIT => bail!(NOT_CONNECTED),
            Self::Reconnecting { deadline, .. } if now >= *deadline => bail!(LOST),
            _ => Ok(()),
        }
    }

    pub fn handle(&mut self, event: Event, now: Instant) -> Result<bool> {
        match event {
            Event::Closed(None) => return Ok(false),
            Event::Closed(Some(reason)) => bail!(reason),
            Event::Failed if matches!(self, Self::Connecting) => bail!(NOT_CONNECTED),
            Event::Failed => bail!(LOST),
            Event::Connected if !matches!(self, Self::Live(_)) => {
                *self = Self::Live(Live::new(self.since().unwrap_or(now)));
            }
            Event::Disconnected => {
                if let Self::Live(live) = self {
                    *self = Self::Reconnecting {
                        since: live.since,
                        deadline: now + CONNECTION_LIMIT,
                    };
                }
            }
            _ => {}
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_keeps_call_time_and_mute_but_discards_stale_audio() {
        let now = Instant::now();
        let mut session = Session::Connecting;
        session.handle(Event::Connected, now).unwrap();
        session.take(Level {
            microphone: 0.2,
            speaker: 0.8,
        });
        session.handle(Event::Connected, now).unwrap();
        assert_eq!(session.status(true), Status::Speaking);

        let later = now + Duration::from_secs(20);
        session.handle(Event::Disconnected, later).unwrap();
        assert_eq!(session.status(true), Status::Connecting);
        assert_eq!(session.loudness(false), 0.);
        session.take(Level {
            microphone: 0.5,
            speaker: 0.5,
        });
        session
            .handle(Event::Connected, later + Duration::from_secs(1))
            .unwrap();
        assert_eq!(session.since(), Some(now));
        assert_eq!(session.status(true), Status::Muted);
        assert_eq!(session.loudness(false), 0.);
        session
            .check_timeout(now, later + Duration::from_secs(20))
            .unwrap();
        assert!(!session.handle(Event::Closed(None), later).unwrap());
    }

    #[test]
    fn disconnects_do_not_extend_either_connection_deadline() {
        let now = Instant::now();
        for (connected, message) in [(false, NOT_CONNECTED), (true, LOST)] {
            let mut session = Session::Connecting;
            if connected {
                session.handle(Event::Connected, now).unwrap();
            }
            session.handle(Event::Disconnected, now).unwrap();
            let before = now + Duration::from_millis(9999);
            session.handle(Event::Disconnected, before).unwrap();
            session.check_timeout(now, before).unwrap();
            let error = session
                .check_timeout(now, now + Duration::from_secs(10))
                .unwrap_err();
            assert_eq!(error.to_string(), message);
            assert_eq!(
                session
                    .handle(Event::Failed, before)
                    .unwrap_err()
                    .to_string(),
                message
            );
        }
    }
}
