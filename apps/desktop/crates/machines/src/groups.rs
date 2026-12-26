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
pub struct SandboxGroups(HashMap<ConnectionId, SandboxGroup>);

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
        self.0.get(&guest)
    }

    fn unambiguous(matches: Vec<Match>) -> Self {
        Self(
            distinct(matches, Match::conflicts)
                .map(|found| (found.guest, found.group))
                .collect(),
        )
    }
}

struct Match {
    guest: ConnectionId,
    sandbox_id: String,
    group: SandboxGroup,
}

impl Match {
    fn conflicts(&self, other: &Self) -> bool {
        self.guest == other.guest
            || self.sandbox_id.eq_ignore_ascii_case(&other.sandbox_id)
            || (self
                .group
                .profile_id
                .eq_ignore_ascii_case(&other.group.profile_id)
                && self.group != other.group)
    }
}

impl Batch {
    async fn load(self, cloud: CloudSession, presence: Arc<Presence>) -> Option<Vec<Match>> {
        let (source, api) = self.api(cloud)?;
        let guests = verify_routes(self.guests, self.server.as_ref()).await?;

        let (sandboxes, profiles) =
            tokio::try_join!(source.list(&api), source.profiles(&api)).ok()?;
        if let Some(owner) = &self.server {
            owner.verify().await?;
        }
        let records = Records {
            sandboxes,
            profiles,
        };
        Some(
            guests
                .into_iter()
                .filter_map(|(guest, info)| {
                    records.resolve(guest, &info, &presence, self.server.as_ref())
                })
                .collect(),
        )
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

async fn verify_routes(
    guests: Vec<Route>,
    owner: Option<&Route>,
) -> Option<Vec<(ConnectionId, ServerInfo)>> {
    let mut checks = JoinSet::new();
    for guest in guests {
        checks.spawn(async move {
            let info = guest.verify().await?;
            Some((guest.client.connection_id(), info))
        });
    }
    if let Some(owner) = owner {
        owner.verify().await?;
    }
    let mut verified = Vec::new();
    while let Some(check) = checks.join_next().await {
        if let Ok(Some(guest)) = check {
            verified.push(guest);
        }
    }
    (!verified.is_empty()).then_some(verified)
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
