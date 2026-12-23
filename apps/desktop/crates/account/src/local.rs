use crate::{
    api::{Cloud, Token},
    links::Origin,
    roster::Roster,
};
use desktop_core::Client;
use serde::{Deserialize, Serialize};

pub(crate) struct LocalMachine {
    pub id: String,
    pub managed: bool,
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
impl Registration {
    fn device(&self, origin: &Origin) -> Option<&str> {
        if !self.connected {
            return None;
        }
        if let Some(url) = &self.server_url
            && Origin::parse(url).ok().as_ref() != Some(origin)
        {
            return None;
        }
        self.device_id.as_deref().filter(|v| !v.trim().is_empty())
    }

    fn managed(&self, origin: &Origin) -> Option<&str> {
        self.device(origin)
            .filter(|_| self.managed_by.as_deref() == Some("app"))
    }

    fn existing(&self, origin: &Origin, roster: &Roster) -> Option<LocalMachine> {
        let id = self.device(origin)?;
        Some(LocalMachine {
            id: id.to_owned(),
            managed: self.managed(origin).is_some() && roster.get(id).is_some(),
        })
    }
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
    pub async fn register(
        &self,
        cloud: &Cloud,
        token: &Token,
        roster: &Roster,
    ) -> anyhow::Result<Option<LocalMachine>> {
        let mut current: Registration = self.0.get("/v1/cloud").await?;
        if current.state.as_deref() == Some("revoked") && current.managed(&cloud.origin).is_some() {
            self.disconnect().await?;
            current = self.0.get("/v1/cloud").await?;
        }
        if current.connected {
            return Ok(current.existing(&cloud.origin, roster));
        }
        #[derive(Deserialize)]
        struct Connected {
            #[serde(rename = "deviceId")]
            id: String,
        }
        let response: Connected = self
            .0
            .post(
                "/v1/cloud/connect",
                &Connect {
                    server_url: cloud.origin.as_str(),
                    session_token: token.value(),
                },
            )
            .await?;
        anyhow::ensure!(!response.id.trim().is_empty(), "Missing local device ID");
        Ok(Some(LocalMachine {
            id: response.id,
            managed: true,
        }))
    }
    async fn disconnect(&self) -> anyhow::Result<()> {
        self.0
            .post::<serde_json::Value>("/v1/cloud/disconnect", &serde_json::json!({}))
            .await?;
        Ok(())
    }
    pub async fn deregister(&self, cloud: &Cloud, token: &Token, id: &str) -> anyhow::Result<()> {
        let current: Registration = self.0.get("/v1/cloud").await?;
        if current.managed(&cloud.origin) == Some(id) {
            self.disconnect().await?;
            let _ = cloud.remove("machines", id, token).await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn recognizes_external_local_registrations_but_only_removes_its_own() {
        let origin = Origin::parse("https://cloud.example").unwrap();
        let roster: Roster =
            serde_json::from_value(serde_json::json!([crate::test_support::machine("this", 1)]))
                .unwrap();
        for (owner, server, local, managed) in [
            ("external", "https://cloud.example", Some("this"), None),
            ("app", "https://other.example", None, None),
            (
                "app",
                "https://cloud.example:443",
                Some("this"),
                Some("this"),
            ),
        ] {
            let registration: Registration = serde_json::from_value(serde_json::json!({
                "deviceId":"this", "connected":true, "managedBy":owner,
                "state":"revoked", "serverUrl":server
            }))
            .unwrap();
            let existing = registration.existing(&origin, &roster);
            assert_eq!(existing.as_ref().map(|m| m.id.as_str()), local);
            assert_eq!(existing.is_some_and(|m| m.managed), managed.is_some());
            assert!(
                !registration
                    .existing(&origin, &Roster::default())
                    .is_some_and(|m| m.managed)
            );
            assert_eq!(registration.managed(&origin), managed);
        }
    }
}
