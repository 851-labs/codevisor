use super::{Changes, Preferences, changes::Request};
use crate::{Client, ServerError};
use anyhow::{Context, Result, ensure};
use reqwest::{Method, RequestBuilder};
use std::sync::Arc;
use tokio::sync::Mutex;
use uuid::Uuid;

const PATH: &str = "/v1/sync/client-preferences";
const MAX_DOCUMENT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
pub struct PreferenceSync {
    client: Client,
    device: Uuid,
    replica: Arc<Mutex<Option<Preferences>>>,
}

impl PreferenceSync {
    pub fn for_local(client: &Client, device_id: Uuid) -> Result<Self> {
        ensure!(
            client.local_boot().is_some(),
            "Client preferences require a verified local server"
        );
        ensure!(!device_id.is_nil(), "Missing preference device ID");
        Ok(Self {
            client: client.clone(),
            device: device_id,
            replica: Arc::default(),
        })
    }

    pub async fn load(&self) -> Result<Preferences> {
        let mut replica = self.replica.lock().await;
        let snapshot = self.fetch(None).await?;
        let current = replica.get_or_insert_with(Preferences::default);
        current.merge(snapshot);
        Ok(current.clone())
    }

    pub async fn save(&self, changes: &Changes, now_ms: i64) -> Result<Option<Preferences>> {
        if changes.is_empty() {
            return Ok(None);
        }
        let mut replica = self.replica.lock().await;
        let known = replica
            .as_mut()
            .context("Load client preferences before editing")?;
        let mut current = known.clone();
        current.merge(self.fetch(None).await?);
        let request = changes.prepare(known, &current, self.device, now_ms)?;
        if !request.entries.is_empty() {
            current.merge(self.fetch(Some(&request)).await?);
        }
        *known = current.clone();
        Ok(Some(current))
    }

    fn request(&self, changes: Option<&Request>) -> Result<RequestBuilder> {
        let request = match changes {
            None => self.client.request(Method::GET, PATH)?,
            Some(body) => self.client.request(Method::PUT, PATH)?.json(body),
        };
        Ok(request.header("accept", "application/json"))
    }

    async fn fetch(&self, changes: Option<&Request>) -> Result<Preferences> {
        ensure!(
            self.client.verify_local_server().await?,
            "Client preferences require the current local server."
        );
        let mut response = self
            .request(changes)?
            .send()
            .await
            .map_err(|e| e.without_url())?;
        let status = response.status();
        if !status.is_success() {
            return Err(ServerError {
                status,
                message: "Could not sync client preferences".into(),
            }
            .into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url())? {
            ensure!(
                bytes.len() + chunk.len() <= MAX_DOCUMENT_BYTES,
                "Client preference document too large"
            );
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).context("Invalid client preference document")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;
    use serde_json::{Value, json};

    const ORIGIN: &str = "http://127.0.0.1:4000";
    const DEVICE: Uuid = Uuid::from_u128(1);

    #[test]
    fn direct_and_relay_connections_without_launch_identity_cannot_sync() -> Result<()> {
        let local = Client::new(ORIGIN, None)?;
        let relay = Client::remote(ORIGIN, "fixture".into())?;
        let remote = Client::new("https://server.example", None)?;
        assert!(PreferenceSync::for_local(&relay, DEVICE).is_err());
        assert!(PreferenceSync::for_local(&remote, DEVICE).is_err());
        assert!(PreferenceSync::for_local(&local, DEVICE).is_err());
        let approved = Client::worktree(4000, 42, "boot".into())?;
        assert!(PreferenceSync::for_local(&approved, Uuid::nil()).is_err());
        Ok(())
    }

    #[test]
    fn packaged_local_server_uses_the_same_preference_document_without_granting_dev_access()
    -> Result<()> {
        let packaged = Client::packaged_server(
            4000,
            42,
            "local".into(),
            crate::ServerBuild {
                version: "1.0".into(),
                build_number: 14,
                source_revision: "local".into(),
            },
        )?;
        assert!(packaged.development_boot().is_none());
        let sync = PreferenceSync::for_local(&packaged, DEVICE)?;
        let request = sync.request(None)?.build()?;
        assert_eq!(
            request.url().as_str(),
            "http://127.0.0.1:4000/v1/sync/client-preferences"
        );
        assert!(PreferenceSync::for_local(&packaged, Uuid::nil()).is_err());
        Ok(())
    }

    #[test]
    fn empty_changes_and_edits_before_the_first_read_finish_without_io() -> Result<()> {
        let client = Client::worktree(4000, 42, "boot".into())?;
        let sync = PreferenceSync::for_local(&client, DEVICE)?;
        let mut changes = Changes::default();
        assert!(matches!(
            sync.save(&changes, 0).now_or_never(),
            Some(Ok(None))
        ));
        changes.record("sidebar.grouping", None, Some(json!("flat")))?;
        assert!(matches!(
            sync.save(&changes, 0).now_or_never(),
            Some(Err(_))
        ));
        Ok(())
    }

    #[test]
    fn reads_have_no_body_and_writes_use_only_the_client_preference_merge_route() -> Result<()> {
        let client = Client::worktree(4000, 42, "boot".into())?;
        let sync = PreferenceSync::for_local(&client, DEVICE)?;
        let get = sync.request(None)?.build()?;
        assert_eq!(get.method(), Method::GET);
        assert!(get.body().is_none());
        assert_eq!(
            get.url().as_str(),
            "http://127.0.0.1:4000/v1/sync/client-preferences"
        );

        let mut changes = Changes::default();
        changes.record("sidebar.rowDetail.handle", None, Some(json!(false)))?;
        let server = Preferences::default();
        let body = changes.prepare(&server, &server, DEVICE, 10)?;
        let put = sync.request(Some(&body))?.build()?;
        assert_eq!(put.method(), Method::PUT);
        assert_eq!(put.url(), get.url());
        let bytes = put.body().and_then(reqwest::Body::as_bytes).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(bytes)?,
            json!({"entries":[{
                "key":"sidebar.rowDetail.handle","value":false,
                "timestamp":{"wallMs":10,"counter":0,"deviceId":DEVICE}
            }]})
        );
        Ok(())
    }
}
