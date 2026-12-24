use crate::{api::Token, links::Origin};
use anyhow::{Result, ensure};
use desktop_core::Client;
use serde::{Deserialize, Serialize, de::IgnoredAny};

pub(crate) struct LocalMachine {
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Registration {
    connected: bool,
    device_id: Option<String>,
    managed_by: Option<String>,
    state: Option<String>,
    server_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Connect<'a> {
    server_url: &'a str,
    session_token: &'a str,
}

#[derive(Clone)]
pub(crate) struct Local(Client);

impl Local {
    pub fn trusted(client: Client) -> Option<Self> {
        if client.is_remote() {
            return None;
        }
        Origin::parse(client.base_url())
            .ok()?
            .is_local()
            .then_some(Self(client))
    }

    pub async fn resolve(&self, origin: &Origin, token: &Token) -> Result<Option<LocalMachine>> {
        let development = std::env::var("CODEVISOR_DESKTOP_DEVELOPMENT_CLOUD").ok();
        Registration::resolve(
            origin,
            development.as_deref(),
            || self.0.get("/v1/cloud"),
            self.0.verify_development_server(),
            async {
                let request = Connect {
                    server_url: origin.as_str(),
                    session_token: token.value(),
                };
                self.0.post("/v1/cloud/connect", &request).await
            },
        )
        .await
    }
}

impl Registration {
    async fn resolve<F: Future<Output = Result<Self>>>(
        origin: &Origin,
        development: Option<&str>,
        mut status: impl FnMut() -> F,
        verify: impl Future<Output = Result<bool>>,
        connect: impl Future<Output = Result<IgnoredAny>>,
    ) -> Result<Option<LocalMachine>> {
        let current = status().await?;
        if !current.vacant() {
            return Ok(current.machine(origin));
        }

        let worktree_cloud = development == Some(origin.as_str())
            && origin.is_local()
            && origin.as_str().starts_with("http://")
            && origin.url("/").port().is_some();
        ensure!(worktree_cloud, "Expected the worktree development Cloud");
        ensure!(verify.await?, "Expected the current development server");
        connect.await?;
        let machine = status().await?.machine(origin);
        ensure!(machine.is_some(), "Local Cloud registration unavailable");
        Ok(machine)
    }

    fn vacant(&self) -> bool {
        !self.connected
            && self.device_id.is_none()
            && self.managed_by.is_none()
            && self.state.is_none()
            && self.server_url.is_none()
    }

    fn machine(self, origin: &Origin) -> Option<LocalMachine> {
        if !self.connected {
            return None;
        }
        if let Some(url) = &self.server_url
            && Origin::parse(url).ok().as_ref() != Some(origin)
        {
            return None;
        }
        let id = self.device_id.filter(|id| !id.trim().is_empty())?;
        Some(LocalMachine { id })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, from_value, json};
    use std::{cell::Cell, future::ready};

    #[test]
    fn only_a_direct_local_server_can_receive_registration_credentials() {
        let address = "http://127.0.0.1:4321";
        let local = Client::new(address, None).unwrap();
        let bridge = Client::remote(address, "bridge-token".into()).unwrap();
        let remote = Client::new("https://machine.example", None).unwrap();

        assert!(Local::trusted(local).is_some());
        assert!(Local::trusted(bridge).is_none());
        assert!(Local::trusted(remote).is_none());
    }

    async fn observe(value: Value) -> Option<LocalMachine> {
        let origin = Origin::parse("https://cloud.example").unwrap();
        let status = || ready(Ok(from_value(value.clone()).unwrap()));
        Registration::resolve(
            &origin,
            None,
            status,
            async { panic!("unexpected verification") },
            async { panic!("unexpected connect") },
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn a_vacant_server_only_joins_the_worktree_development_cloud() {
        let dev = "http://127.0.0.1:8787";
        for (address, development) in [
            (dev, None),
            (dev, Some("http://127.0.0.1:8788")),
            ("https://cloud.example", Some("https://cloud.example")),
            ("https://localhost:8787", Some("https://localhost:8787")),
            ("http://localhost", Some("http://localhost")),
        ] {
            let origin = Origin::parse(address).unwrap();
            let status = || ready(Ok(from_value(json!({"connected":false})).unwrap()));
            let local =
                Registration::resolve(&origin, development, status, ready(Ok(true)), async {
                    panic!("sent a session for an unexpected Cloud")
                })
                .await;
            assert!(local.is_err());
        }
    }

    #[tokio::test]
    async fn a_vacant_server_must_be_verified_before_receiving_a_session() {
        let origin = Origin::parse("http://localhost:8787").unwrap();
        for result in [Ok(false), Err(anyhow::anyhow!("server changed"))] {
            let status = || ready(Ok(from_value(json!({"connected":false})).unwrap()));
            let local = Registration::resolve(
                &origin,
                Some(origin.as_str()),
                status,
                ready(result),
                async { panic!("sent a session to an unverified server") },
            )
            .await;
            assert!(local.is_err());
        }
    }

    #[tokio::test]
    async fn discovered_registrations_are_local_hints_even_when_revoked() {
        for (owner, state, server, local) in [
            ("app", "connected", "https://cloud.example", Some("this")),
            ("app", "revoked", "https://cloud.example:443", Some("this")),
            ("external", "revoked", "https://cloud.example", Some("this")),
            ("app", "revoked", "https://other.example", None),
        ] {
            let existing = observe(json!({
                "deviceId":"this", "connected":true, "managedBy":owner,
                "state":state, "serverUrl":server
            }))
            .await;
            assert_eq!(existing.as_ref().map(|m| m.id.as_str()), local);
        }
    }

    #[tokio::test]
    async fn incomplete_status_prevents_automatic_registration() {
        for value in [
            json!({"connected":true,"managedBy":"app"}),
            json!({"connected":true,"deviceId":" "}),
            json!({"connected":false,"managedBy":"app"}),
            json!({"connected":false,"state":"revoked"}),
            json!({"connected":false,"deviceId":"old"}),
            json!({"connected":false,"serverUrl":"https://other.example"}),
        ] {
            assert!(observe(value).await.is_none());
        }
    }

    #[tokio::test]
    async fn a_shared_connect_protects_the_live_local_device_even_if_it_changed() {
        let origin = Origin::parse("http://127.0.0.1:8787").unwrap();
        for (id, server, expected) in [
            ("joined", "http://127.0.0.1:8787/", Some("joined")),
            ("replacement", "http://127.0.0.1:8787", Some("replacement")),
            ("joined", "https://other.example", None),
        ] {
            let joined = Cell::new(false);
            let status = || {
                let current = if joined.get() {
                    json!({
                        "connected":true, "deviceId":id, "serverUrl":server, "managedBy":"app"
                    })
                } else {
                    json!({"connected":false})
                };
                ready(Ok(from_value(current).unwrap()))
            };
            let local = Registration::resolve(
                &origin,
                Some(origin.as_str()),
                status,
                ready(Ok(true)),
                async {
                    joined.set(true);
                    Ok(from_value(json!({"deviceId":"joined"}))?)
                },
            )
            .await;
            match expected {
                Some(expected) => assert_eq!(local.unwrap().unwrap().id, expected),
                None => assert!(local.is_err()),
            }
        }
    }
}
