use crate::{
    api::{Cloud, Token},
    links::Origin,
};
use desktop_core::Client;
use serde::{Deserialize, Serialize};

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
    fn managed(&self, origin: &Origin) -> Option<&str> {
        if !self.connected || self.managed_by.as_deref() != Some("app") {
            return None;
        }
        if let Some(url) = &self.server_url
            && Origin::parse(url).ok().as_ref() != Some(origin)
        {
            return None;
        }
        self.device_id.as_deref().filter(|v| !v.is_empty())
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
        Origin::parse(client.base_url())
            .ok()?
            .is_local()
            .then_some(Self(client))
    }
    pub async fn register(
        &self,
        cloud: &Cloud,
        token: &Token,
        roster: &[String],
    ) -> anyhow::Result<Option<String>> {
        let mut current: Registration = self.0.get("/v1/cloud").await?;
        if current.state.as_deref() == Some("revoked") && current.managed(&cloud.origin).is_some() {
            self.disconnect().await?;
            current = self.0.get("/v1/cloud").await?;
        }
        if current.connected {
            return Ok(current
                .managed(&cloud.origin)
                .filter(|id| roster.iter().any(|m| m == id))
                .map(str::to_owned));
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
        Ok(Some(response.id))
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
    fn only_the_same_cloud_app_registration_is_eligible_for_removal() {
        let origin = Origin::parse("https://cloud.example").unwrap();
        for (owner, server, expect) in [
            ("external", "https://cloud.example", None),
            ("app", "https://other.example", None),
            ("app", "https://cloud.example:443", Some("this")),
        ] {
            let registration:Registration=serde_json::from_value(serde_json::json!({"deviceId":"this","connected":true,"managedBy":owner,"state":"revoked","serverUrl":server})).unwrap();
            assert_eq!(registration.managed(&origin), expect);
        }
    }
}
