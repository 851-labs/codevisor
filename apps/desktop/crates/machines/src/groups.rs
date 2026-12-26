mod records;
mod workspace;
pub use workspace::{
    SandboxPower, WorkspaceGuest, WorkspaceResume, WorkspaceSandbox, WorkspaceWake,
};
mod routes;

use crate::{CloudSession, api::Api, cloud::Presence, machine::ServerInfo, sandbox_api::Source};
use anyhow::{Result, anyhow, ensure};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use records::Records;
use routes::{Batch, Route};
use std::{collections::HashMap, sync::Arc};
use tokio::task::JoinSet;

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SandboxGroups(HashMap<ConnectionId, Display>);

#[derive(Clone, Debug, Eq, PartialEq)]
enum Display {
    Group(SandboxGroup),
    Suspended(SandboxSuspension),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SandboxSuspension {
    pub provider: String,
    pub owner_device_id: String,
    pub owner: Option<ConnectionId>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SandboxGroup {
    pub profile_id: String,
    pub name: String,
    pub provider: String,
    pub owner_device_id: String,
    pub owner: Option<ConnectionId>,
    pub host_machine_id: Option<String>,
    pub account_id: Option<String>,
}

impl SandboxGroups {
    pub async fn load(cloud: CloudSession, routes: Vec<(Machine, Client, String)>) -> Result<Self> {
        if routes.is_empty() {
            return Ok(Self::default());
        }
        let presence = Arc::new(
            cloud
                .machines()
                .await
                .map_err(|_| anyhow!("Couldn’t verify the Cloud machine list."))?,
        );
        let mut reads = JoinSet::new();
        for batch in routes::batches(&presence, routes) {
            reads.spawn(batch.load(cloud.clone(), presence.clone()));
        }

        let mut loaded = reads.is_empty();
        let mut matches = Vec::new();
        while let Some(read) = reads.join_next().await {
            if let Ok(Some(mut owned)) = read {
                loaded = true;
                matches.append(&mut owned);
            }
        }
        ensure!(loaded, "Couldn’t verify sandbox profiles.");
        Ok(Self::unambiguous(matches))
    }

    pub fn get(&self, guest: ConnectionId) -> Option<&SandboxGroup> {
        match self.0.get(&guest)? {
            Display::Group(group) => Some(group),
            Display::Suspended(_) => None,
        }
    }

    pub fn suspended(&self, guest: ConnectionId) -> Option<&SandboxSuspension> {
        match self.0.get(&guest)? {
            Display::Suspended(suspension) => Some(suspension),
            Display::Group(_) => None,
        }
    }

    fn unambiguous(matches: Vec<Match>) -> Self {
        Self(
            distinct(matches, Match::conflicts)
                .map(|found| (found.guest, found.display))
                .collect(),
        )
    }
}

struct Match {
    guest: ConnectionId,
    sandbox_id: String,
    display: Display,
}

impl Match {
    fn conflicts(&self, other: &Self) -> bool {
        self.guest == other.guest
            || self.sandbox_id.eq_ignore_ascii_case(&other.sandbox_id)
            || matches!((&self.display, &other.display), (Display::Group(a), Display::Group(b))
                if a.profile_id.eq_ignore_ascii_case(&b.profile_id) && a != b)
    }
}

impl Batch {
    async fn load(self, cloud: CloudSession, presence: Arc<Presence>) -> Option<Vec<Match>> {
        let (source, api) = self.api(cloud)?;
        if let Some(owner) = &self.server {
            owner.verify().await?;
        }
        let (sandboxes, profiles) = tokio::join!(source.list(&api), source.profiles(&api));
        let records = Records {
            sandboxes: sandboxes.ok()?,
            profiles: profiles.unwrap_or_default(),
        };
        let mut found = Vec::new();
        let mut online = Vec::new();
        for guest in self.guests {
            if let Some(sleeping) = records.suspended(&guest, &presence, self.server.as_ref()) {
                found.push(sleeping);
            } else if guest.registration(&presence).is_some() && !records.profiles.is_empty() {
                online.push(guest);
            }
        }
        let guests = verify_routes(online).await;
        if let Some(owner) = &self.server {
            owner.verify().await?;
        }
        found.extend(guests.into_iter().filter_map(|(guest, info)| {
            records.resolve(guest, &info, &presence, self.server.as_ref())
        }));
        Some(found)
    }

    fn api(&self, cloud: CloudSession) -> Option<(Source, Api)> {
        let (source, api) = match &self.server {
            Some(owner) => (Source::Server, Api::new(owner.client.clone())),
            None => {
                let mut api = Api::new(self.guests.first()?.client.clone());
                api.cloud = Some(cloud);
                (Source::Cloud, api)
            }
        };
        Some((source, api))
    }
}

async fn verify_routes(guests: Vec<Route>) -> Vec<(ConnectionId, ServerInfo)> {
    let mut checks = JoinSet::new();
    for guest in guests {
        checks.spawn(async move {
            let info = guest.verify().await?;
            Some((guest.client.connection_id(), info))
        });
    }
    let mut verified = Vec::new();
    while let Some(check) = checks.join_next().await {
        if let Ok(Some(guest)) = check {
            verified.push(guest);
        }
    }
    verified
}

fn distinct<T>(items: Vec<T>, conflicts: fn(&T, &T) -> bool) -> impl Iterator<Item = T> {
    let unique: Vec<_> = items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            !items
                .iter()
                .enumerate()
                .any(|(i, other)| i != index && conflicts(item, other))
        })
        .collect();
    items
        .into_iter()
        .zip(unique)
        .filter_map(|(item, keep)| keep.then_some(item))
}

fn only<T>(mut matches: impl Iterator<Item = T>) -> Option<T> {
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

#[cfg(test)]
mod tests;
