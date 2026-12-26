use super::{
    ChatAvailability, ChatMachine, ChatMachines, CloudSession, Creator, Host, SandboxProfile,
    machines::{Peer, Peers},
    profiles,
};
use crate::{api::Api, catalog::Availability, sandbox_api::Source};
use anyhow::{Context, Result};
use desktop_core::ConnectionId;
use std::collections::HashMap;
use tokio::task::JoinSet;

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
pub(super) enum Endpoint {
    Cloud,
    Machine(ConnectionId),
}

enum Response {
    Peer(String, Option<Peer>),
    Availability(Endpoint, Option<Availability>),
}

struct Pending {
    index: usize,
    profile: SandboxProfile,
    source: Source,
}

pub(super) struct Checks {
    pub composer: Host,
    pub cloud: Option<CloudSession>,
    probes: Peers,
    verified: HashMap<String, Host>,
    pending: Vec<Pending>,
    answers: HashMap<Endpoint, Statuses>,
}

impl Checks {
    pub(super) fn new(composer: Host, cloud: Option<CloudSession>, probes: Peers) -> Self {
        Self {
            verified: [(composer.info.id.clone(), composer.clone())].into(),
            composer,
            cloud,
            probes,
            pending: Vec::new(),
            answers: HashMap::new(),
        }
    }

    pub(super) fn add(&mut self, index: usize, profile: &SandboxProfile, source: Source) {
        self.pending.push(Pending {
            index,
            profile: profile.clone(),
            source,
        });
    }

    pub(super) async fn resolve(
        mut self,
        mut catalog: ChatMachines,
        mut progress: impl FnMut(&ChatMachines),
    ) -> Result<ChatMachines> {
        let mut tasks = JoinSet::new();
        for (id, client) in &self.probes {
            let device = catalog
                .machine(id)
                .and_then(|m| m.device_id.clone())
                .context("The sandbox host changed.")?;
            let id = id.clone();
            let client = client.clone();
            tasks.spawn(async move {
                let peer = Peer::load(client, &id, device).await.ok();
                Response::Peer(id, peer)
            });
        }
        self.check(&mut tasks, &self.composer.info.id, Source::Server);
        self.check(&mut tasks, &self.composer.info.id, Source::Cloud);
        while !tasks.is_empty() {
            progress(&catalog);
            match tasks
                .join_next()
                .await
                .context("Lost the sandbox availability check.")??
            {
                Response::Peer(id, peer) => {
                    self.accept_peer(&mut catalog, &id, peer);
                    self.check(&mut tasks, &id, Source::Server);
                }
                Response::Availability(endpoint, answer) => {
                    self.accept(&mut catalog, endpoint, answer)
                }
            }
        }
        Ok(catalog)
    }

    fn check(&self, tasks: &mut JoinSet<Response>, id: &str, source: Source) {
        let Some(host) = self.verified.get(id) else {
            return;
        };
        if !self.pending.iter().any(|row| {
            row.source == source && (source == Source::Cloud || row.host_id(&self.composer) == id)
        }) {
            return;
        }
        let endpoint = Endpoint::of(source, host);
        let mut api = Api::new(host.client.clone());
        if source == Source::Cloud {
            api.cloud = self.cloud.clone();
        }
        tasks.spawn(async move {
            Response::Availability(endpoint, source.availability(&api).await.ok())
        });
    }

    pub(super) fn accept_peer(&mut self, catalog: &mut ChatMachines, id: &str, peer: Option<Peer>) {
        let Some(client) = self.probes.remove(id) else {
            return;
        };
        let Some(machine) = catalog.machines.iter_mut().find(|m| {
            m.id == id
                && !m.is_current
                && m.availability == ChatAvailability::Checking
                && m.connection_id.is_none()
        }) else {
            return;
        };
        if let Some(peer) = peer.filter(|p| {
            p.host.client.connection_id() == client.connection_id()
                && p.host.info.id == id
                && p.host.info.cloud_device_id == machine.device_id
                && machine.device_id.is_some()
        }) {
            machine.connection_id = Some(client.connection_id());
            machine.features.clone_from(&peer.host.info.features);
            machine.capabilities = peer.capabilities;
            machine.availability = ChatAvailability::Available;
            self.verified.insert(id.to_owned(), peer.host);
        } else {
            machine.availability =
                ChatAvailability::Unavailable("This machine isn’t connected.".into());
        }
        self.settle(catalog);
    }

    pub(super) fn accept(
        &mut self,
        catalog: &mut ChatMachines,
        endpoint: Endpoint,
        answer: Option<Availability>,
    ) {
        if let Endpoint::Machine(connection) = endpoint
            && !self
                .verified
                .values()
                .any(|host| host.client.connection_id() == connection)
        {
            return;
        }
        self.answers
            .entry(endpoint)
            .or_insert_with(|| Statuses::new(answer));
        self.settle(catalog);
    }

    fn settle(&mut self, catalog: &mut ChatMachines) {
        self.pending.retain(|pending| {
            let id = pending.host_id(&self.composer);
            if self.probes.contains_key(id) {
                return true;
            }
            let Some(machine) = catalog.machines.iter().find(|m| m.id == id) else {
                return false;
            };
            let Some(profile) = catalog
                .profiles
                .get_mut(pending.index)
                .filter(|row| **row == pending.profile)
            else {
                return false;
            };
            let Some(host) = self.verified.get(id).filter(|host| {
                machine.connection_id == Some(host.client.connection_id())
                    && machine.device_id == host.info.cloud_device_id
                    && machine.is_available()
            }) else {
                profile.availability =
                    ChatAvailability::Unavailable("The sandbox host isn’t connected.".into());
                return false;
            };
            let Some(answer) = self.answers.get(&Endpoint::of(pending.source, host)) else {
                return true;
            };
            profile.availability = answer.status(machine, profile);
            if matches!(
                profile.availability,
                ChatAvailability::Available | ChatAvailability::Full(_)
            ) {
                catalog.creators.insert(
                    profile.id.clone(),
                    Creator {
                        composer: self.composer.clone(),
                        host: host.clone(),
                        cloud: self.cloud.clone(),
                        source: pending.source,
                        profile: profile.clone(),
                    },
                );
            }
            false
        });
    }
}

impl Pending {
    fn host_id<'a>(&'a self, composer: &'a Host) -> &'a str {
        self.profile
            .host_machine_id
            .as_deref()
            .unwrap_or(&composer.info.id)
    }
}

impl Endpoint {
    fn of(source: Source, host: &Host) -> Self {
        match source {
            Source::Cloud => Self::Cloud,
            Source::Server => Self::Machine(host.client.connection_id()),
        }
    }
}

struct Statuses(Option<HashMap<String, ChatAvailability>>);

impl Statuses {
    fn new(answer: Option<Availability>) -> Self {
        Self(answer.map(|answer| {
            let mut rows = HashMap::new();
            for entry in answer.profiles {
                let status = profiles::disabled(&entry).unwrap_or(ChatAvailability::Available);
                rows.entry(entry.profile_id)
                    .and_modify(|value| *value = Self::failed())
                    .or_insert(status);
            }
            rows
        }))
    }

    fn status(&self, machine: &ChatMachine, profile: &SandboxProfile) -> ChatAvailability {
        if let Some(status) = self
            .0
            .as_ref()
            .and_then(|m| m.get(&profile.id))
            .filter(|s| !s.is_available())
        {
            return status.clone();
        }
        if profile
            .capability
            .as_ref()
            .is_some_and(|capability| !machine.can_host(capability))
        {
            return ChatAvailability::Unavailable(format!(
                "{} can’t run this sandbox profile.",
                machine.name
            ));
        }
        if self.0.is_none() {
            Self::failed()
        } else {
            ChatAvailability::Available
        }
    }

    fn failed() -> ChatAvailability {
        ChatAvailability::Unavailable(
            "Couldn’t verify sandbox availability. Refresh to try again.".into(),
        )
    }
}
