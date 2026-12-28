mod reply;

use super::Desk;
use crate::profile::sidebar::Owner;
use desktop_core::{Client, ConnectionId, navigation::Machine};
use std::time::Duration;

const PATH: &str = "/v1/machines";
const TIMEOUT: Duration = Duration::from_millis(500);
const MAX_BYTES: usize = 256 * 1024;

pub(super) struct Local {
    pub multiple: bool,
}

#[derive(PartialEq, Eq)]
pub(super) struct Scope {
    connection: ConnectionId,
    account: Option<String>,
    device: Option<String>,
}

impl Desk {
    pub(super) fn roster_scope(&self) -> Option<Scope> {
        self.verified_navigation()?;
        if !verified_local(&self.client, &self.machine, &self.owner) {
            return None;
        }
        Some(Scope {
            connection: self.client.connection_id(),
            account: self.routes.account.clone(),
            device: self.approved_device().map(str::to_owned),
        })
    }

    pub(super) fn sidebar_local(&self) -> Option<Local> {
        let scope = self.roster_scope()?;
        Some(Local {
            multiple: self.sections.roster.as_ref() == Some(&scope),
        })
    }

    pub(super) fn update_roster(
        &mut self,
        roster: Option<Scope>,
        cx: &mut gpui::Context<Self>,
    ) -> bool {
        let current = roster.filter(|scope| self.roster_scope().as_ref() == Some(scope));
        if self.sections.roster == current {
            return false;
        }
        self.sections.roster = current;
        self.refresh_palette_workspaces(cx);
        true
    }
}

pub(super) async fn load(client: &Client, scope: Option<Scope>) -> Option<Scope> {
    let scope = scope.filter(|key| key.connection == client.connection_id())?;
    let server = client.verified_server_id()?;
    let count = tokio::time::timeout(TIMEOUT, fetch(client, server))
        .await
        .ok()??;
    (count >= 2).then_some(scope)
}

fn verified_local(client: &Client, machine: &Machine, owner: &Owner) -> bool {
    client.local_boot().is_some()
        && client.is_local_installation(machine)
        && owner.direct_origin().is_none()
        && owner.device().is_none()
        && owner.server == machine.id
        && owner.instance() == machine.machine_id.as_deref()
}

async fn fetch(client: &Client, server: &str) -> Option<usize> {
    let mut response = client
        .request("GET".parse().ok()?, PATH)
        .ok()?
        .header("accept", "application/json")
        .send()
        .await
        .ok()?;
    if response.status().as_u16() != 200
        || response
            .content_length()
            .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return None;
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    reply::persistent_count(&bytes, server)
}

#[cfg(test)]
mod tests;
