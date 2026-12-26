mod checks;
mod direct;
mod machines;
mod profiles;

use crate::{
    CloudSession, SandboxRequest, SandboxReservation,
    api::{Api, Data},
    machine::ServerInfo,
    sandbox_api::{Scope, Source},
};
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, ConnectionId};
use std::{collections::HashMap, sync::Arc};

#[derive(Clone, Default)]
pub struct ChatMachines {
    pub machines: Vec<ChatMachine>,
    pub profiles: Vec<SandboxProfile>,
    pub warnings: Vec<String>,
    creators: HashMap<String, Creator>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatMachine {
    pub id: String,
    pub name: String,
    pub is_current: bool,
    pub online: bool,
    pub device_id: Option<String>,
    pub icon: Option<String>,
    pub connection_id: Option<ConnectionId>,
    pub features: Vec<String>,
    pub capabilities: Vec<String>,
    pub availability: ChatAvailability,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SandboxProfile {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub machine_noun: String,
    pub account_id: Option<String>,
    pub account_name: Option<String>,
    pub host_machine_id: Option<String>,
    pub host_name: Option<String>,
    pub capability: Option<String>,
    pub runs_in_cloud: bool,
    pub waits_for_send: bool,
    pub availability: ChatAvailability,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatAvailability {
    Checking,
    Available,
    Unavailable(String),
    Full(String),
}

impl ChatMachines {
    pub async fn load(
        client: Client,
        cloud: Option<CloudSession>,
        peers: Vec<(String, Client)>,
    ) -> Result<Self> {
        Self::load_with_progress(client, cloud, peers, |_| {}).await
    }

    pub async fn load_with_progress(
        client: Client,
        cloud: Option<CloudSession>,
        peers: Vec<(String, Client)>,
        progress: impl FnMut(&Self),
    ) -> Result<Self> {
        if client.is_runner() {
            let info = ServerInfo::load(&client).await?;
            return Ok(Self {
                machines: vec![ChatMachine {
                    id: info.id,
                    name: info.name,
                    is_current: true,
                    online: true,
                    device_id: info.cloud_device_id,
                    icon: info.icon,
                    connection_id: Some(client.connection_id()),
                    features: info.features,
                    capabilities: Vec::new(),
                    availability: ChatAvailability::Available,
                }],
                ..Self::default()
            });
        }
        let expected = machines::composer_id(&client, &peers)?;
        let mut api = Api::new(client);
        api.cloud = cloud;
        let data = api.sandbox_data(Scope::Choices).await?;
        let info = data
            .info
            .as_ref()
            .context("Couldn’t verify the current machine.")?;
        ensure!(
            expected.is_none_or(|id| id == info.id),
            "The current machine changed. Refresh before trying again."
        );
        let composer = Host::new(api.server, info)?;
        let routes = if expected.is_some() {
            peers.as_slice()
        } else {
            &[]
        };
        let (catalog, checks) = Self::checking(data, composer, api.cloud, routes)?;
        checks.resolve(catalog, progress).await
    }

    pub fn machine(&self, id: &str) -> Option<&ChatMachine> {
        self.machines.iter().find(|machine| machine.id == id)
    }

    pub fn profile(&self, id: &str) -> Option<&SandboxProfile> {
        self.profiles.iter().find(|profile| profile.id == id)
    }

    pub fn checks_pending(&self) -> bool {
        self.machines
            .iter()
            .any(|row| row.availability == ChatAvailability::Checking)
            || self
                .profiles
                .iter()
                .any(|row| row.availability == ChatAvailability::Checking)
    }

    pub fn reset_profile_checks(&mut self) {
        self.creators.clear();
        for profile in &mut self.profiles {
            profile.availability = ChatAvailability::Checking;
        }
    }

    pub fn reserve(&self, request: SandboxRequest) -> Result<SandboxReservation> {
        SandboxReservation::new(self.available_creator(&request.profile_id)?, request)
    }

    pub fn restore(&self, request: SandboxRequest) -> Result<SandboxReservation> {
        let creator = self.creator(&request.profile_id)?;
        SandboxReservation::pending(creator.clone(), request)
    }

    pub(super) fn available_creator(&self, profile_id: &str) -> Result<Creator> {
        let creator = self.creator(profile_id)?;
        ensure!(
            creator.profile.is_available(),
            "Choose an available sandbox profile."
        );
        Ok(creator.clone())
    }

    fn creator(&self, profile_id: &str) -> Result<&Creator> {
        let creator = self
            .creators
            .get(profile_id)
            .context("Choose an available sandbox profile.")?;
        ensure!(
            self.profile(profile_id) == Some(&creator.profile),
            "The sandbox profile changed. Refresh before trying again."
        );
        Ok(creator)
    }

    fn checking(
        data: Data,
        composer: Host,
        cloud: Option<CloudSession>,
        routes: &[(String, Client)],
    ) -> Result<(Self, checks::Checks)> {
        let (machines, peers) = machines::choices(&data, &composer, routes)?;
        let mut choices = Self {
            machines,
            ..Self::default()
        };
        let mut checks = checks::Checks::new(composer, cloud, peers);
        choices.add_profiles(&data, &mut checks);
        choices.warnings = data.warnings;
        Ok((choices, checks))
    }
}

impl ChatMachine {
    pub fn is_available(&self) -> bool {
        self.availability.is_available()
    }

    pub fn supports(&self, feature: &str) -> bool {
        self.features.iter().any(|name| name == feature)
    }

    pub fn can_host(&self, capability: &str) -> bool {
        self.is_available() && self.capabilities.iter().any(|name| name == capability)
    }
}

impl SandboxProfile {
    pub fn is_available(&self) -> bool {
        self.availability.is_available()
    }
}

impl ChatAvailability {
    pub fn is_available(&self) -> bool {
        *self == Self::Available
    }

    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Checking | Self::Available => None,
            Self::Full(reason) | Self::Unavailable(reason) => Some(reason),
        }
    }
}

#[derive(Clone)]
pub(crate) struct Creator {
    pub composer: Host,
    pub host: Host,
    pub cloud: Option<CloudSession>,
    pub source: Source,
    pub profile: SandboxProfile,
}

#[derive(Clone)]
pub(crate) struct Host {
    pub client: Client,
    pub info: Arc<ServerInfo>,
}

impl Host {
    fn new(client: Client, info: &ServerInfo) -> Result<Self> {
        ensure!(
            client.matches_server(
                &info.id,
                info.machine_id.as_deref(),
                info.cloud_device_id.as_deref()
            ) && info
                .cloud_device_id
                .as_deref()
                .is_none_or(|id| !id.is_empty()
                    && id.trim() == id
                    && !id.contains(char::is_control)),
            "The machine changed. Refresh before trying again."
        );
        Ok(Self {
            client,
            info: Arc::new(info.clone()),
        })
    }

    pub async fn verify(&self) -> Result<()> {
        let info: ServerInfo = self.client.get("/v1/info").await?;
        ensure!(
            info.id == self.info.id
                && info.machine_id == self.info.machine_id
                && info.cloud_device_id == self.info.cloud_device_id,
            "The machine changed. Refresh before trying again."
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests;
