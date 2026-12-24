use super::{AccountEvent, Link, Roster, State};
use crate::SandboxInterruption;

impl Link {
    pub(super) fn interruption(&self, roster: &Roster) -> Option<AccountEvent> {
        let State::Ready(connection) = &self.state else {
            return None;
        };
        let attempt = &self.attempt;
        let device = attempt.device();
        let origin = attempt.origin.as_ref().filter(|o| o.cloud_owned())?;
        if !connection.proof.valid()
            || connection.proof.identity.server_id() != device
            || roster.registration(device).is_some_and(|machine| {
                machine.ephemeral != attempt.origin
                    || machine.target.public_key() != attempt.pin
                    || machine.target.server_id().is_some_and(|id| id != device)
            })
        {
            return None;
        }
        Some(AccountEvent::SandboxInterrupted(SandboxInterruption {
            connection: connection.client.connection_id(),
            device: device.into(),
            sandbox: attempt.sandbox_id.clone()?,
            provider: origin.provider.clone(),
            public_key: attempt.pin.clone(),
        }))
    }

    pub(super) fn valid(&self) -> bool {
        match &self.state {
            State::Ready(ready) => ready.proof.valid(),
            State::Connecting | State::Failed => true,
        }
    }

    pub(super) fn has_connection(&self, connection: desktop_core::ConnectionId) -> bool {
        matches!(&self.state, State::Ready(ready) if ready.client.connection_id() == connection)
    }

    pub(super) fn event(&self) -> Option<AccountEvent> {
        let State::Ready(connection) = &self.state else {
            return None;
        };
        if !connection.proof.valid() {
            return None;
        }
        Some(AccountEvent::ConnectRemote {
            machine_id: self.attempt.target.device_id.clone(),
            client: connection.client.clone(),
        })
    }
}
