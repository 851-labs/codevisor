mod endpoint;
#[cfg(test)]
mod tests;

use crate::{
    AccountEvent, MachineAccess,
    error::Result,
    identity::Identity,
    pins::{Pins, Review, Trust},
    roster::{Machine, Roster, Sandbox, Target},
};
use desktop_relay::Config;
use endpoint::{Connection, Endpoint};
use gpui::Task;
use std::{collections::BTreeMap, sync::Arc};

pub(crate) struct Remotes {
    identity: Arc<Identity>,
    direct: bool,
    pub pins: Result<Arc<Pins>>,
    endpoint: Option<Arc<Endpoint>>,
    approved_keys: BTreeMap<String, String>,
    links: BTreeMap<String, Link>,
}

struct Link {
    attempt: Arc<Attempt>,
    state: State,
}

enum State {
    Connecting { _task: Task<()> },
    Ready(Connection),
    Failed,
}

pub(crate) struct Attempt {
    endpoint: Arc<Endpoint>,
    target: Target,
    origin: Option<Sandbox>,
    sandbox_id: Option<String>,
    pin: String,
}

pub(crate) enum Selection {
    Started,
    Open(AccountEvent),
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Status {
    Unavailable(&'static str),
    KeyChanged,
    Connect,
    Connecting,
    Connected,
    Retry,
}

impl Remotes {
    pub fn new(identity: Arc<Identity>, direct: bool, pins: Result<Arc<Pins>>) -> Self {
        Self {
            identity,
            direct,
            pins,
            endpoint: None,
            approved_keys: BTreeMap::new(),
            links: BTreeMap::new(),
        }
    }

    pub fn configure(&mut self, config: Config) {
        if self
            .endpoint
            .as_ref()
            .is_some_and(|e| e.config == config && e.direct == self.direct)
        {
            return;
        }
        self.endpoint = Some(Arc::new(Endpoint::new(
            self.identity.clone(),
            config,
            self.direct,
        )));
    }

    pub fn allow_direct_paths(&mut self, direct: bool) {
        self.direct = direct;
        if let Some(endpoint) = &self.endpoint {
            self.configure(endpoint.config.clone());
        }
    }

    pub fn network_changed(&self) {
        if let Some(endpoint) = &self.endpoint {
            endpoint.network_changed();
        }
    }

    pub fn access(&self, roster: &Roster, local: Option<&str>) -> Option<MachineAccess> {
        let endpoint = self.endpoint.as_ref()?;
        let pins = self.pins.as_ref().ok()?;
        if !endpoint.config.enabled(endpoint.direct) {
            return None;
        }
        let changed_keys = roster
            .registrations()
            .filter(|machine| Some(machine.id()) != local)
            .filter(|machine| matches!(pins.trust(machine), Trust::Changed(_)))
            .map(|machine| machine.id().to_owned())
            .collect();
        Some(MachineAccess {
            local_device_id: local.map(str::to_owned),
            changed_keys,
        })
    }

    pub fn status(&self, machine: &Machine) -> Status {
        let Some(endpoint) = &self.endpoint else {
            return Status::Unavailable("Connecting to Cloud…");
        };
        let Ok(pins) = &self.pins else {
            return Status::Unavailable("Keys unavailable");
        };
        match pins.trust(machine) {
            Trust::Changed(_) => return Status::KeyChanged,
            Trust::Checking => return Status::Unavailable("Verifying…"),
            Trust::Invalid => return Status::Unavailable("Invalid key"),
            Trust::Verified(_) => {}
        }
        if !machine.target.online {
            return Status::Unavailable("Offline");
        }
        if !endpoint.config.enabled(endpoint.direct) {
            return Status::Unavailable("Relay unavailable");
        }
        if !machine.target.has_route(&endpoint.config, endpoint.direct) {
            return Status::Unavailable("No tunnel");
        }
        match self.links.get(machine.id()).map(|link| &link.state) {
            Some(State::Connecting { .. }) => Status::Connecting,
            Some(State::Ready(_)) => Status::Connected,
            Some(State::Failed) => Status::Retry,
            None => Status::Connect,
        }
    }

    pub fn review(&self, machine: &Machine) -> Option<Review> {
        self.endpoint.as_ref()?;
        self.pins.as_ref().ok()?.review(machine)
    }

    pub fn reviewed(&mut self, roster: &Roster, review: &Review, pins: Arc<Pins>) {
        if let Some(machine) = roster.get(&review.id)
            && self.review(machine).as_ref() == Some(review)
            && matches!(pins.trust(machine), Trust::Verified(key) if key == review.presented)
        {
            self.approved_keys
                .insert(review.id.clone(), review.presented.clone());
        }
        self.pins = Ok(pins);
    }

    pub fn owns_connection(
        &self,
        roster: &Roster,
        device: &str,
        connection: desktop_core::ConnectionId,
    ) -> bool {
        let Some(link) = self.links.get(device) else {
            return false;
        };
        link.has_connection(connection)
            && self
                .endpoint
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &link.attempt.endpoint))
            && roster
                .registration(device)
                .is_some_and(|machine| link.attempt.matches(machine, &self.pins))
    }

    pub fn reject_identity(
        &mut self,
        device: &str,
        connection: desktop_core::ConnectionId,
    ) -> bool {
        if !self
            .links
            .get(device)
            .is_some_and(|link| link.has_connection(connection))
        {
            return false;
        }
        self.approved_keys.remove(device);
        self.links.remove(device);
        true
    }

    pub fn destination_pending(&self, roster: &Roster, device: &str) -> bool {
        let Some(machine) = roster.get(device) else {
            return false;
        };
        self.approved_keys.get(device).map(String::as_str) == Some(machine.target.public_key())
            && self.status(machine) == Status::Connecting
    }

    pub fn reconnect_candidates(&self, roster: &Roster, local: Option<&str>) -> Vec<String> {
        self.approved_keys
            .keys()
            .filter(|id| self.reconnect_target(roster, local, id).is_some())
            .cloned()
            .collect()
    }

    pub fn reconnect(
        &mut self,
        roster: &Roster,
        local: Option<&str>,
        id: &str,
        start: impl FnOnce(Arc<Attempt>) -> Task<()>,
    ) -> bool {
        let Some(machine) = self.reconnect_target(roster, local, id) else {
            return false;
        };
        matches!(self.select(machine, None, start), Some(Selection::Started))
    }

    fn reconnect_target<'a>(
        &self,
        roster: &'a Roster,
        local: Option<&str>,
        id: &str,
    ) -> Option<&'a Machine> {
        let machine = roster.get(id)?;
        if local == Some(id) || self.approved_keys.get(id)? != machine.target.public_key() {
            return None;
        }
        matches!(self.status(machine), Status::Connect | Status::Retry).then_some(machine)
    }

    pub fn select(
        &mut self,
        machine: &Machine,
        sandbox_id: Option<&str>,
        start: impl FnOnce(Arc<Attempt>) -> Task<()>,
    ) -> Option<Selection> {
        if !self.valid_destination(machine, sandbox_id) {
            return None;
        }
        match self.status(machine) {
            Status::Connected => return self.links.get(machine.id())?.event().map(Selection::Open),
            Status::Connect | Status::Retry => {}
            _ => return None,
        }
        let Trust::Verified(pin) = self.pins.as_ref().ok()?.trust(machine) else {
            return None;
        };
        let attempt = Arc::new(Attempt {
            target: machine.target.clone(),
            origin: machine.ephemeral.clone(),
            sandbox_id: sandbox_id.map(str::to_owned),
            pin: pin.to_owned(),
            endpoint: self.endpoint.clone()?,
        });
        let task = start(attempt.clone());
        self.links.insert(
            machine.id().to_owned(),
            Link {
                attempt,
                state: State::Connecting { _task: task },
            },
        );
        Some(Selection::Started)
    }

    fn valid_destination(&self, machine: &Machine, sandbox_id: Option<&str>) -> bool {
        if machine.ephemeral.is_some() != sandbox_id.is_some() {
            return false;
        }
        if let Some(id) = sandbox_id {
            if matches!(id, "" | "." | "..")
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            {
                return false;
            }
            if self.links.iter().any(|(device, link)| {
                device != machine.id()
                    && link.attempt.sandbox_id.as_deref() == Some(id)
                    && !matches!(link.state, State::Failed)
            }) {
                return false;
            }
        }
        self.links.get(machine.id()).is_none_or(|link| {
            matches!(link.state, State::Failed) || link.attempt.sandbox_id.as_deref() == sandbox_id
        })
    }

    pub fn finish(
        &mut self,
        attempt: &Arc<Attempt>,
        result: anyhow::Result<Connection>,
    ) -> Option<AccountEvent> {
        let link = self.links.get_mut(&attempt.target.device_id)?;
        if !Arc::ptr_eq(attempt, &link.attempt) || !matches!(link.state, State::Connecting { .. }) {
            return None;
        }
        let Ok(connection) = result else {
            link.state = State::Failed;
            return Some(AccountEvent::DisconnectRemote(
                attempt.target.device_id.clone(),
            ));
        };
        if attempt.origin.is_none() {
            self.approved_keys
                .insert(attempt.target.device_id.clone(), attempt.pin.clone());
        }
        link.state = State::Ready(connection);
        link.event()
    }

    pub fn reconcile(&mut self, roster: &Roster) -> Vec<AccountEvent> {
        self.approved_keys.retain(|id, key| {
            roster
                .get(id)
                .is_some_and(|machine| machine.target.public_key() == key.as_str())
        });
        self.reconcile_links(roster)
    }

    fn reconcile_links(&mut self, roster: &Roster) -> Vec<AccountEvent> {
        let mut events = vec![];
        self.links.retain(|id, link| {
            let keep = self
                .endpoint
                .as_ref()
                .is_some_and(|e| Arc::ptr_eq(e, &link.attempt.endpoint))
                && roster
                    .registration(id)
                    .is_some_and(|m| link.attempt.matches(m, &self.pins));
            if !keep && !matches!(link.state, State::Failed) {
                events.push(AccountEvent::DisconnectRemote(id.clone()));
            }
            keep
        });
        events
    }

    pub fn close(&mut self) -> Vec<AccountEvent> {
        self.endpoint = None;
        self.reconcile_links(&Roster::default())
    }
}

impl Attempt {
    pub async fn connect(&self) -> anyhow::Result<Connection> {
        let mut connection = self
            .endpoint
            .clone()
            .connect(self.target.clone(), &self.pin)
            .await?;
        if let Some(id) = self.sandbox_id.as_deref()
            && self.origin.as_ref().is_some_and(Sandbox::cloud_owned)
        {
            connection
                .client
                .bind_cloud_sandbox(&self.target.device_id, id)?;
        }
        Ok(connection)
    }

    fn matches(&self, machine: &Machine, pins: &Result<Arc<Pins>>) -> bool {
        self.target == machine.target
            && self.origin == machine.ephemeral
            && pins.as_ref().is_ok_and(
                |pins| matches!(pins.trust(machine),Trust::Verified(pin) if pin == self.pin),
            )
    }
}

impl Link {
    fn has_connection(&self, connection: desktop_core::ConnectionId) -> bool {
        matches!(&self.state, State::Ready(ready) if ready.client.connection_id() == connection)
    }

    fn event(&self) -> Option<AccountEvent> {
        let State::Ready(connection) = &self.state else {
            return None;
        };
        Some(AccountEvent::ConnectRemote {
            machine_id: self.attempt.target.device_id.clone(),
            client: connection.client.clone(),
        })
    }
}
