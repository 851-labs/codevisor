use super::{distinct, only};
use crate::{
    catalog::cloud_hosted,
    cloud::{Device, Presence},
    machine::ServerInfo,
    sandbox::valid_id,
};
use desktop_core::{Client, navigation::Machine};
use std::collections::HashMap;

pub(super) const CLOUD: &str = "codevisor-cloud";

pub(super) struct Batch {
    pub server: Option<Route>,
    pub guests: Vec<Route>,
}

#[derive(Clone)]
pub(super) struct Route {
    pub machine: Machine,
    pub client: Client,
    pub device: String,
}

pub(super) fn batches(presence: &Presence, routes: Vec<(Machine, Client, String)>) -> Vec<Batch> {
    let routes: Vec<_> = routes
        .into_iter()
        .map(|(machine, client, device)| Route {
            machine,
            client,
            device,
        })
        .collect();
    let mut hosts = HashMap::new();
    let mut guests = HashMap::<&str, Vec<Route>>::new();
    for route in distinct(routes, Route::conflicts) {
        let Some(device) = route.identity(presence) else {
            continue;
        };
        if device.ephemeral.is_none() && !route.client.is_runner() && route.online(device) {
            hosts.insert(device.device_id.as_str(), route);
        } else if let Some(owner) = route.guest_owner(device) {
            guests.entry(owner).or_default().push(route);
        }
    }

    guests
        .into_iter()
        .filter_map(|(owner, guests)| {
            let server = if owner == CLOUD {
                if presence
                    .machines
                    .iter()
                    .any(|d| d.device_id.eq_ignore_ascii_case(CLOUD))
                {
                    return None;
                }
                None
            } else {
                Some(hosts.remove(owner)?)
            };
            Some(Batch { server, guests })
        })
        .collect()
}

impl Route {
    fn ids(&self) -> impl Iterator<Item = &str> {
        [
            Some(self.machine.id.as_str()),
            self.machine.machine_id.as_deref(),
            Some(self.device.as_str()),
        ]
        .into_iter()
        .flatten()
    }

    pub(super) fn claims(&self, id: &str) -> bool {
        if let Some((prefix, device)) = id.split_once(':')
            && prefix.eq_ignore_ascii_case("cloud")
        {
            return device.eq_ignore_ascii_case(&self.device);
        }
        self.ids().any(|key| key.eq_ignore_ascii_case(id))
    }

    pub(super) fn conflicts(&self, other: &Self) -> bool {
        self.client.connection_id() == other.client.connection_id()
            || other.ids().any(|id| self.claims(id))
            || self
                .client
                .runner_sandbox_id()
                .zip(other.client.runner_sandbox_id())
                .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
    }

    pub(super) fn registration<'a>(&self, presence: &'a Presence) -> Option<&'a Device> {
        self.identity(presence).filter(|device| self.online(device))
    }

    fn online(&self, device: &Device) -> bool {
        device.online && (!self.client.is_relayed() || device.tunnel.is_some())
    }

    pub(super) fn identity<'a>(&self, presence: &'a Presence) -> Option<&'a Device> {
        if !self
            .ids()
            .all(|id| valid_id(id) && !id.eq_ignore_ascii_case(CLOUD))
            || (self.client.is_remote() && !self.client.is_relayed())
            || self.client.machine_scope(&self.machine).is_none()
        {
            return None;
        }
        let device = only(presence.machines.iter().filter(|row| {
            self.claims(&row.device_id)
                || row.server_id.as_deref().is_some_and(|id| self.claims(id))
        }))?;
        (device.device_id == self.device
            && device
                .server_id
                .as_ref()
                .is_none_or(|id| id == &self.machine.id))
        .then_some(device)
    }

    pub(super) fn guest_owner<'a>(&self, device: &'a Device) -> Option<&'a str> {
        let origin = device.ephemeral.as_ref()?;
        let owner = origin.owner_device_id.as_deref()?;
        if !self.client.is_relayed() || !valid_id(owner) || self.claims(owner) {
            return None;
        }
        if let Some(runner) = self.client.runner_device()
            && (runner != self.device || !self.client.runner_sandbox_id().is_some_and(valid_id))
        {
            return None;
        }
        let provider = origin.provider.as_str();
        let supported = Self::supports(provider, owner, self.client.is_runner());
        supported.then_some(owner)
    }

    pub(super) fn supports(provider: &str, owner: &str, runner: bool) -> bool {
        if owner == CLOUD {
            cloud_hosted(provider)
        } else {
            !runner && matches!(provider, "tart" | "apple-container" | "tart-orchard")
        }
    }

    pub(super) async fn verify(&self) -> Option<ServerInfo> {
        let info = ServerInfo::load(&self.client).await.ok()?;
        self.matches(&info).then_some(info)
    }

    pub(super) fn matches(&self, info: &ServerInfo) -> bool {
        info.id == self.machine.id
            && info.machine_id == self.machine.machine_id
            && info.platform == self.machine.platform
            && info.cloud_device_id.as_ref() == Some(&self.device)
            && info.runner_sandbox.as_deref() == self.client.runner_sandbox_id()
    }
}
