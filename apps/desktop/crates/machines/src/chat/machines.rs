use super::{ChatAvailability, ChatMachine, Host};
use crate::{
    api::Data,
    catalog::{Availability, Vendors},
    machine::{Machine, ServerInfo},
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use std::collections::{HashMap, HashSet};
use tokio::task::JoinSet;

pub(super) type Peers = HashMap<String, Peer>;

pub(super) struct Peer {
    pub host: Host,
    pub availability: Option<Availability>,
    pub capabilities: Vec<String>,
}

pub(super) fn composer_id<'a>(
    client: &Client,
    peers: &'a [(String, Client)],
) -> Result<Option<&'a str>> {
    let expected = peers
        .iter()
        .find(|(_, peer)| peer.connection_id() == client.connection_id());
    let Some((id, _)) = expected else {
        ensure!(!client.is_relayed(), "This machine is no longer connected.");
        return Ok(None);
    };
    ensure!(
        approved(peers, id).is_some(),
        "Ambiguous machine connection."
    );
    Ok(Some(id))
}

pub(super) async fn load_peers(data: &Data, peers: &[(String, Client)]) -> Peers {
    let mut checks = JoinSet::new();
    let mut seen = HashSet::new();
    for machine in data
        .machines
        .iter()
        .filter(|m| m.online && m.can_disconnect())
    {
        if !seen.insert(&machine.id) {
            continue;
        }
        let Some(device) = data
            .device(machine)
            .filter(|d| d.online && d.ephemeral.is_none())
        else {
            continue;
        };
        let Some(client) = approved(peers, &machine.id).filter(|client| !client.is_runner()) else {
            continue;
        };
        let id = machine.id.clone();
        let device_id = device.device_id.clone();
        let checks_profiles = data
            .catalog
            .profiles
            .iter()
            .any(|profile| data.catalog.placement(profile).id == Some(id.as_str()));
        checks.spawn(Peer::load(client, id, device_id, checks_profiles));
    }

    let mut result = Peers::new();
    while let Some(checked) = checks.join_next().await {
        if let Ok(Ok(peer)) = checked {
            result.insert(peer.host.info.id.clone(), peer);
        }
    }
    result
}

pub(super) fn choices(data: &Data, composer: &Host, peers: &Peers) -> Result<Vec<ChatMachine>> {
    let mut machines = Vec::new();
    let mut ids = HashSet::new();
    let mut devices = HashSet::new();
    let info = &composer.info;
    let fallback = info.current();
    let roster = data
        .machines
        .iter()
        .chain(data.current().is_none().then_some(&fallback));
    for machine in roster {
        ensure!(
            !machine.id.trim().is_empty()
                && machine.is_current == (machine.id == info.id)
                && ids.insert(machine.id.to_ascii_lowercase()),
            "Ambiguous machine list."
        );
        let device = data.device(machine);
        if machine.ephemeral.is_some() || device.is_some_and(|d| d.ephemeral.is_some()) {
            continue;
        }
        if let Some(device) = device {
            ensure!(devices.insert(&device.device_id), "Ambiguous machine list.");
        }

        let peer = peers.get(&machine.id);
        let mut choice = ChatMachine {
            id: machine.id.clone(),
            name: machine.name.clone(),
            is_current: machine.is_current,
            online: machine.online,
            device_id: device.map(|d| d.device_id.clone()),
            icon: device.and_then(|d| d.icon.clone()),
            connection_id: None,
            features: Vec::new(),
            capabilities: Vec::new(),
            availability: machine_availability(machine, peer),
        };
        if machine.is_current {
            choice.connection_id = Some(composer.client.connection_id());
            choice.device_id.clone_from(&info.cloud_device_id);
            choice.icon = info.icon.clone().or(choice.icon);
            choice.features.clone_from(&info.features);
            choice
                .capabilities
                .clone_from(&data.catalog.vendors.capabilities);
        } else if let Some(peer) = peer {
            choice.connection_id = Some(peer.host.client.connection_id());
            choice.features.clone_from(&peer.host.info.features);
            choice.capabilities.clone_from(&peer.capabilities);
        }
        machines.push(choice);
    }
    machines.sort_by_key(|machine| !machine.is_current);
    Ok(machines)
}

fn approved(peers: &[(String, Client)], id: &str) -> Option<Client> {
    let mut matching = peers
        .iter()
        .filter(|(name, _)| name.eq_ignore_ascii_case(id));
    let (name, candidate) = matching.next()?;
    let aliased = peers.iter().any(|(other, client)| {
        other != name && client.connection_id() == candidate.connection_id()
    });
    (name == id && matching.next().is_none() && !aliased).then(|| candidate.clone())
}

fn machine_availability(machine: &Machine, peer: Option<&Peer>) -> ChatAvailability {
    if !machine.online {
        return ChatAvailability::Unavailable("Offline".into());
    }
    if machine.is_current || peer.is_some() {
        ChatAvailability::Available
    } else {
        ChatAvailability::Unavailable("This machine isn’t connected.".into())
    }
}

impl Peer {
    async fn load(
        client: Client,
        id: String,
        device_id: String,
        checks_profiles: bool,
    ) -> Result<Self> {
        let info: ServerInfo = client.get("/v1/info").await?;
        ensure!(
            info.id == id && info.cloud_device_id == Some(device_id),
            "The sandbox host changed."
        );
        let host = Host::new(client, &info)?;
        let (vendors, availability) =
            tokio::join!(host.client.get::<Vendors>("/v1/sandbox-providers"), async {
                if checks_profiles {
                    host.client
                        .get::<Availability>("/v1/sandbox-profiles/availability")
                        .await
                        .ok()
                } else {
                    None
                }
            },);
        Ok(Self {
            host,
            availability,
            capabilities: vendors.unwrap_or_default().capabilities,
        })
    }
}
