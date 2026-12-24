use super::Delivery;
use anyhow::{Result, ensure};
use serde::Deserialize;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Placement {
    Sent,
    Steered,
    Queued,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    pub(super) accepted: bool,
    session_id: Option<String>,
    queue_item_id: Option<String>,
    delivered: Option<String>,
    #[serde(default)]
    pub steer_declined: bool,
}

impl Receipt {
    pub(super) fn validate(&self, session: &str, message: &str) -> Result<()> {
        ensure!(self.accepted, "The server didn’t accept this message.");
        ensure!(
            self.session_id
                .as_deref()
                .is_none_or(|id| id.eq_ignore_ascii_case(session))
                && self
                    .queue_item_id
                    .as_deref()
                    .is_none_or(|id| id.eq_ignore_ascii_case(message)),
            "The server acknowledged a different message."
        );
        Ok(())
    }

    pub(super) fn runner(mut self, session: &str, message: &str, priority: bool) -> Result<Self> {
        let valid = match (self.delivered.as_deref(), self.queue_item_id.as_deref()) {
            (Some("sent"), None) => !priority,
            (Some("sent" | "queued"), Some(id)) => id == message,
            _ => false,
        };
        ensure!(
            self.accepted && self.session_id.as_deref() == Some(session) && valid,
            "Couldn’t verify delivery on this runner."
        );
        self.steer_declined = false;
        Ok(self)
    }

    pub fn verified_placement(&self, session: &str, message: &str) -> Option<Placement> {
        self.session_id.as_ref().filter(|id| !id.is_empty())?;
        self.queue_item_id.as_ref().filter(|id| !id.is_empty())?;
        self.validate(session, message).ok()?;
        self.reported_placement()
            .filter(|placement| !self.steer_declined || *placement == Placement::Queued)
    }

    fn reported_placement(&self) -> Option<Placement> {
        match self.delivered.as_deref()? {
            "sent" => Some(Placement::Sent),
            "steered" => Some(Placement::Steered),
            "queued" => Some(Placement::Queued),
            _ => None,
        }
    }

    pub fn placement(&self, requested: Delivery) -> Placement {
        self.reported_placement().unwrap_or(
            if self.steer_declined || requested == Delivery::Queue {
                Placement::Queued
            } else {
                Placement::Steered
            },
        )
    }
}
