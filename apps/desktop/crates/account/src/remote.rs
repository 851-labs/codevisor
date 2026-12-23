mod endpoint;
#[cfg(test)]
mod tests;

use crate::{
    AccountEvent,
    error::Result,
    identity::Identity,
    pins::{Pins, Review, Trust},
    roster::{Machine, Roster, Target},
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
    pin: String,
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

    pub fn select(
        &mut self,
        machine: &Machine,
        start: impl FnOnce(Arc<Attempt>) -> Task<()>,
    ) -> Option<AccountEvent> {
        match self.status(machine) {
            Status::Connected => return self.links.get(machine.id())?.event(),
            Status::Connect | Status::Retry => {}
            _ => return None,
        }
        let Trust::Verified(pin) = self.pins.as_ref().ok()?.trust(machine) else {
            return None;
        };
        let attempt = Arc::new(Attempt {
            target: machine.target.clone(),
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
        None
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
        link.state = match result {
            Ok(connection) => State::Ready(connection),
            Err(_) => State::Failed,
        };
        link.event()
    }

    pub fn reconcile(&mut self, roster: &Roster) -> Vec<AccountEvent> {
        let mut events = vec![];
        self.links.retain(|id, link| {
            let keep = self
                .endpoint
                .as_ref()
                .is_some_and(|e| Arc::ptr_eq(e, &link.attempt.endpoint))
                && roster
                    .get(id)
                    .is_some_and(|m| link.attempt.matches(m, &self.pins));
            if !keep && matches!(link.state, State::Ready(_)) {
                events.push(AccountEvent::DisconnectRemote(id.clone()));
            }
            keep
        });
        events
    }

    pub fn close(&mut self) -> Vec<AccountEvent> {
        self.endpoint = None;
        self.reconcile(&Roster::default())
    }
}

impl Attempt {
    pub async fn connect(&self) -> anyhow::Result<Connection> {
        self.endpoint
            .clone()
            .connect(self.target.clone(), &self.pin)
            .await
    }

    fn matches(&self, machine: &Machine, pins: &Result<Arc<Pins>>) -> bool {
        self.target == machine.target
            && pins.as_ref().is_ok_and(
                |pins| matches!(pins.trust(machine),Trust::Verified(pin) if pin == self.pin),
            )
    }
}

impl Link {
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
