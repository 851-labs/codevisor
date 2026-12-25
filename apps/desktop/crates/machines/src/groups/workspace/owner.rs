use super::{CHANGED, CLOUD, Route, WorkspaceGuest, WorkspaceSandbox, only};
use crate::{CloudSession, api::Api, cloud::Presence, sandbox::Sandbox, sandbox_api::Source};
use anyhow::{Result, ensure};
use std::sync::Arc;

pub(super) struct Owner {
    pub(super) server: Option<Route>,
    pub(super) cloud: CloudSession,
}

impl Owner {
    pub(super) fn new(
        cloud: CloudSession,
        device: &str,
        routes: &[Route],
        presence: &Presence,
    ) -> Option<Self> {
        let server = if device == CLOUD {
            None
        } else {
            let server = only(routes.iter().filter(|route| route.device == device))?;
            if routes.iter().any(|other| {
                !std::ptr::eq(server, other) && (server.conflicts(other) || other.conflicts(server))
            }) {
                return None;
            }
            Some(server.clone())
        };
        let owner = Self { server, cloud };
        owner.registered(presence).then_some(owner)
    }

    pub(super) fn registered(&self, presence: &Presence) -> bool {
        match &self.server {
            None => !presence.machines.iter().any(|row| {
                row.device_id.eq_ignore_ascii_case(CLOUD)
                    || row
                        .server_id
                        .as_ref()
                        .is_some_and(|s| s.eq_ignore_ascii_case(CLOUD))
            }),
            Some(server) => {
                !server.client.is_runner()
                    && server
                        .registration(presence)
                        .is_some_and(|device| device.ephemeral.is_none())
            }
        }
    }

    pub(super) async fn verify(&self) -> Result<()> {
        if let Some(server) = &self.server {
            if !server.client.is_relayed() {
                ensure!(server.client.verify_development_server().await?, CHANGED);
            }
            ensure!(server.verify().await.is_some(), CHANGED);
        }
        Ok(())
    }

    pub(super) async fn inventory(
        self,
        guests: Vec<WorkspaceGuest>,
    ) -> Result<Vec<WorkspaceSandbox>> {
        self.verify().await?;
        let records = self.list().await?;
        let owner = Arc::new(self);
        Ok(guests
            .into_iter()
            .filter_map(|guest| WorkspaceSandbox::resolve(guest, owner.clone(), &records))
            .collect())
    }

    pub(super) async fn list(&self) -> Result<Vec<Sandbox>> {
        match &self.server {
            Some(route) => Source::Server.list(&Api::new(route.client.clone())).await,
            None => self.cloud.sandboxes().await,
        }
    }

    pub(super) async fn get(&self, id: &str) -> Result<Sandbox> {
        match &self.server {
            Some(route) => {
                Source::Server
                    .sandbox(&Api::new(route.client.clone()), id)
                    .await
            }
            None => self.cloud.sandbox(id).await,
        }
    }

    pub(super) async fn wake(&self, id: &str) -> Result<Sandbox> {
        match &self.server {
            Some(route) => {
                Source::Server
                    .post(
                        &Api::new(route.client.clone()),
                        &format!("sandboxes/{id}/wake"),
                        &serde_json::json!({}),
                    )
                    .await
            }
            None => self.cloud.wake_sandbox(id).await,
        }
    }
}
