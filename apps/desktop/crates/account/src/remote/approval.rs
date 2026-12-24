use super::{Attempt, Machine, Pins, Trust, endpoint::Proof};
use anyhow::{Result, ensure};
use desktop_relay::{IdentityMismatch, ServerIdentity};

pub(super) struct Approval {
    pin: String,
    server: Server,
}

enum Server {
    Reviewed(Option<String>),
    Connected(ServerIdentity),
}

impl Approval {
    pub(super) fn reviewed(machine: &Machine) -> Self {
        Self {
            pin: machine.target.public_key().to_owned(),
            server: Server::Reviewed(machine.target.server_id().map(str::to_owned)),
        }
    }

    pub(super) fn connected(attempt: &Attempt, proof: &Proof) -> Self {
        Self {
            pin: attempt.pin.clone(),
            server: Server::Connected(proof.identity.clone()),
        }
    }

    pub(super) fn matches(&self, machine: &Machine, pins: Option<&Pins>) -> bool {
        if let Some(pins) = pins
            && !matches!(pins.trust(machine), Trust::Verified(key) if key == self.pin)
        {
            return false;
        }
        let server = match &self.server {
            Server::Reviewed(id) => id.as_deref(),
            Server::Connected(identity) => Some(identity.server_id()),
        };
        self.pin == machine.target.public_key()
            && server
                .zip(machine.target.server_id())
                .is_none_or(|(expected, current)| expected == current)
    }

    pub(super) fn verify(previous: Option<&Self>, attempt: &Attempt, proof: &Proof) -> Result<()> {
        ensure!(proof.valid(), IdentityMismatch::Server);
        let Some(previous) = previous else {
            return Ok(());
        };
        ensure!(previous.pin == attempt.pin, IdentityMismatch::Key);
        let matches = match &previous.server {
            Server::Reviewed(id) => id
                .as_ref()
                .is_none_or(|id| id == proof.identity.server_id()),
            Server::Connected(old) => old == &proof.identity,
        };
        ensure!(matches, IdentityMismatch::Server);
        Ok(())
    }
}
