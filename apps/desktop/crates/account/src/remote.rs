mod approval;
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
use approval::Approval;
use desktop_relay::{Config, IdentityMismatch};
use endpoint::{Connection, Endpoint};
use gpui::Task;
use std::{collections::BTreeMap, sync::Arc};

pub(crate) struct Remotes {
    identity: Arc<Identity>,
    direct: bool,
    pub pins: Result<Arc<Pins>>,
    endpoint: Option<Arc<Endpoint>>,
    approvals: BTreeMap<String, Approval>,
    links: BTreeMap<String, Link>,
}

struct Link {
    attempt: Arc<Attempt>,
    state: State,
    _task: Task<()>,
}

enum State {
    Connecting,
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
            approvals: BTreeMap::new(),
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
            connectable: roster
                .registrations()
                .filter(|machine| {
                    Some(machine.id()) != local
                        && machine.ephemeral.is_none()
                        && matches!(self.status(machine), Status::Connect | Status::Retry)
                })
                .map(|machine| machine.id().to_owned())
                .collect(),
            verified_keys: roster
                .registrations()
                .filter(|machine| Some(machine.id()) != local)
                .filter_map(|machine| {
                    let Trust::Verified(pin) = pins.trust(machine) else {
                        return None;
                    };
                    use aws_lc_rs::digest;
                    let key = hex::encode(digest::digest(&digest::SHA256, pin.as_bytes()));
                    Some((machine.id().to_owned(), key))
                })
                .collect(),
            sandboxes: roster
                .registrations()
                .filter_map(|machine| Some((machine.id().to_owned(), machine.ephemeral.clone()?)))
                .collect(),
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
            Trust::Changed(_) => Status::KeyChanged,
            Trust::Checking => Status::Unavailable("Verifying…"),
            Trust::Invalid => Status::Unavailable("Invalid key"),
            Trust::Verified(_) => self.route_status(machine, endpoint),
        }
    }

    fn route_status(&self, machine: &Machine, endpoint: &Endpoint) -> Status {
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
            Some(State::Connecting) => Status::Connecting,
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
            self.approvals
                .insert(review.id.clone(), Approval::reviewed(machine));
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
            && link.valid()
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
        self.forget(device)
    }

    pub fn monitor(
        &self,
        device: &str,
    ) -> Option<(
        desktop_core::ConnectionId,
        tokio::sync::watch::Receiver<bool>,
    )> {
        let State::Ready(connection) = &self.links.get(device)?.state else {
            return None;
        };
        Some((
            connection.client.connection_id(),
            connection.proof.rejected.clone(),
        ))
    }

    pub fn forget(&mut self, device: &str) -> bool {
        let link = self.links.remove(device);
        let approval = self.approvals.remove(device);
        link.is_some() || approval.is_some()
    }

    pub fn can_resume(&self, roster: &Roster, local: Option<&str>, device: &str) -> bool {
        self.approved_machine(roster, local, device).is_some()
    }

    fn approved_machine<'a>(
        &self,
        roster: &'a Roster,
        local: Option<&str>,
        device: &str,
    ) -> Option<&'a Machine> {
        let machine = roster.get(device)?;
        let approval = self.approvals.get(device)?;
        (local != Some(device)
            && approval.matches(machine, self.pins.as_deref().ok())
            && self.links.get(device).is_none_or(Link::valid))
        .then_some(machine)
    }

    pub fn destination_pending(&self, roster: &Roster, device: &str) -> bool {
        self.approved_machine(roster, None, device)
            .is_some_and(|machine| self.status(machine) == Status::Connecting)
    }

    pub fn reconnect_candidates(&self, roster: &Roster, local: Option<&str>) -> Vec<String> {
        self.approvals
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
        let machine = self.approved_machine(roster, local, id)?;
        matches!(self.status(machine), Status::Connect | Status::Retry).then_some(machine)
    }

    pub fn select(
        &mut self,
        machine: &Machine,
        sandbox_id: Option<&str>,
        start: impl FnOnce(Arc<Attempt>) -> Task<()>,
    ) -> Option<Selection> {
        let pins = self.pins.as_ref().ok()?.clone();
        self.select_with_trust(machine, sandbox_id, pins.trust(machine), start)
    }

    fn select_with_trust(
        &mut self,
        machine: &Machine,
        sandbox_id: Option<&str>,
        trust: Trust<'_>,
        start: impl FnOnce(Arc<Attempt>) -> Task<()>,
    ) -> Option<Selection> {
        let Trust::Verified(pin) = trust else {
            return None;
        };
        if pin != machine.target.public_key() || !self.valid_destination(machine, sandbox_id) {
            return None;
        }
        let endpoint = self.endpoint.as_ref()?;
        match self.route_status(machine, endpoint) {
            Status::Connected => return self.links.get(machine.id())?.event().map(Selection::Open),
            Status::Connect | Status::Retry => {}
            _ => return None,
        }
        let attempt = Arc::new(Attempt {
            target: machine.target.clone(),
            origin: machine.ephemeral.clone(),
            sandbox_id: sandbox_id.map(str::to_owned),
            pin: pin.to_owned(),
            endpoint: endpoint.clone(),
        });
        let task = start(attempt.clone());
        self.links.insert(
            machine.id().to_owned(),
            Link {
                attempt,
                state: State::Connecting,
                _task: task,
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
        let device = &attempt.target.device_id;
        let link = self.links.get_mut(device)?;
        if !Arc::ptr_eq(attempt, &link.attempt) || !matches!(link.state, State::Connecting) {
            return None;
        }
        let result = result.and_then(|connection| {
            Approval::verify(self.approvals.get(device), attempt, &connection.proof)?;
            Ok(connection)
        });
        let connection = match result {
            Ok(connection) => connection,
            Err(error) => {
                if error.is::<IdentityMismatch>()
                    || desktop_core::sync::is_identity_mismatch(&error)
                {
                    self.forget(device);
                } else {
                    link.state = State::Failed;
                }
                return Some(AccountEvent::DisconnectRemote(device.clone()));
            }
        };
        if attempt.origin.is_none() {
            self.approvals.insert(
                device.clone(),
                Approval::connected(attempt, &connection.proof),
            );
        }
        link.state = State::Ready(connection);
        link.event()
    }

    pub fn reconcile(&mut self, roster: &Roster) -> Vec<AccountEvent> {
        self.approvals.retain(|id, approval| {
            roster
                .get(id)
                .is_some_and(|machine| approval.matches(machine, self.pins.as_deref().ok()))
        });
        self.reconcile_links(roster)
    }

    fn reconcile_links(&mut self, roster: &Roster) -> Vec<AccountEvent> {
        let mut events = vec![];
        self.links.retain(|id, link| {
            let valid = link.valid();
            if !valid {
                self.approvals.remove(id);
            }
            let keep = valid
                && self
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
    pub fn device(&self) -> &str {
        &self.target.device_id
    }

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
    fn valid(&self) -> bool {
        match &self.state {
            State::Ready(ready) => ready.proof.valid(),
            State::Connecting | State::Failed => true,
        }
    }

    fn has_connection(&self, connection: desktop_core::ConnectionId) -> bool {
        matches!(&self.state, State::Ready(ready) if ready.client.connection_id() == connection)
    }

    fn event(&self) -> Option<AccountEvent> {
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
