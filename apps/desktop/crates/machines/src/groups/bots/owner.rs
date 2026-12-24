use super::{BotGuest, BotSandbox, CHANGED, CLOUD, Route, only};
use crate::{CloudSession, api::Api, cloud::Presence, sandbox::Sandbox, sandbox_api::Source};
use anyhow::{Result, ensure};
use std::sync::Arc;

pub(super) struct Owner {
    pub(super) server: Option<Route>,
    pub(super) cloud: CloudSession,
    source: Source,
    api: Api,
}

impl Owner {
    pub(super) fn new(
        cloud: CloudSession,
        device: &str,
        routes: &[Route],
        presence: &Presence,
    ) -> Option<Self> {
        let (server, source, api) = if device == CLOUD {
            let mut api = Api::new(routes.first()?.client.clone());
            api.cloud = Some(cloud.clone());
            (None, Source::Cloud, api)
        } else {
            let server = only(routes.iter().filter(|route| route.device == device))?;
            if routes.iter().any(|other| {
                !std::ptr::eq(server, other) && (server.conflicts(other) || other.conflicts(server))
            }) {
                return None;
            }
            (
                Some(server.clone()),
                Source::Server,
                Api::new(server.client.clone()),
            )
        };
        let owner = Self {
            server,
            cloud,
            source,
            api,
        };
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

    pub(super) async fn inventory(self, guests: Vec<BotGuest>) -> Result<Vec<BotSandbox>> {
        self.verify().await?;
        let records = self.list().await?;
        let owner = Arc::new(self);
        Ok(guests
            .into_iter()
            .filter_map(|guest| BotSandbox::resolve(guest, owner.clone(), &records))
            .collect())
    }

    pub(super) async fn list(&self) -> Result<Vec<Sandbox>> {
        self.source.list(&self.api).await
    }

    pub(super) async fn get(&self, id: &str) -> Result<Sandbox> {
        self.source.sandbox(&self.api, id).await
    }

    pub(super) async fn wake(&self, id: &str) -> Result<Sandbox> {
        self.source
            .post(
                &self.api,
                &format!("sandboxes/{id}/wake"),
                &serde_json::json!({}),
            )
            .await
    }
}
