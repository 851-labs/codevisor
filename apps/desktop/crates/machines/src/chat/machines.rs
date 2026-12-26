use super::{ChatAvailability, ChatMachine, Host};
use crate::{
    api::Data,
    catalog::Vendors,
    machine::{Machine, ServerInfo},
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use std::collections::{HashMap, HashSet};

pub(super) type Peers = HashMap<String, Client>;

pub(super) struct Peer {
    pub host: Host,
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

pub(super) fn choices(
    data: &Data,
    composer: &Host,
    routes: &[(String, Client)],
) -> Result<(Vec<ChatMachine>, Peers)> {
    let mut peers = Peers::new();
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

        if machine.can_disconnect()
            && machine.online
            && device.is_some_and(|d| d.online)
            && let Some(client) = approved(routes, &machine.id).filter(|c| !c.is_runner())
        {
            peers.insert(machine.id.clone(), client);
        }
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
            availability: machine_availability(machine, peers.contains_key(&machine.id)),
        };
        if machine.is_current {
            choice.connection_id = Some(composer.client.connection_id());
            choice.device_id.clone_from(&info.cloud_device_id);
            choice.icon = info.icon.clone().or(choice.icon);
            choice.features.clone_from(&info.features);
            choice
                .capabilities
                .clone_from(&data.catalog.vendors.capabilities);
        }
        machines.push(choice);
    }
    machines.sort_by_key(|machine| !machine.is_current);
    Ok((machines, peers))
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

fn machine_availability(machine: &Machine, checking: bool) -> ChatAvailability {
    if !machine.online {
        return ChatAvailability::Unavailable("Offline".into());
    }
    if machine.is_current {
        ChatAvailability::Available
    } else if checking {
        ChatAvailability::Checking
    } else {
        ChatAvailability::Unavailable("This machine isn’t connected.".into())
    }
}

impl Peer {
    pub(super) async fn load(client: Client, id: &str, device_id: String) -> Result<Self> {
        let info: ServerInfo = client.get("/v1/info").await?;
        ensure!(
            info.id == id && info.cloud_device_id == Some(device_id),
            "The sandbox host changed."
        );
        let host = Host::new(client, &info)?;
        let vendors = host.client.get::<Vendors>("/v1/sandbox-providers").await;
        Ok(Self {
            host,
            capabilities: vendors.unwrap_or_default().capabilities,
        })
    }
}
