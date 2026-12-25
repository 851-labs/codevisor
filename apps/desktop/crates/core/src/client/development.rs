use super::{Client, Endpoint, json};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::env;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Development {
    origin: String,
    boot_id: String,
    pid: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    boot_id: String,
    process_id: u32,
}

impl Development {
    pub(super) fn launched(endpoint: &Endpoint) -> Result<Option<Self>> {
        if !endpoint.loopback
            || env::var("CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN").as_deref() != Ok(endpoint.origin())
        {
            return Ok(None);
        }
        let record = env::var("CODEVISOR_DESKTOP_DEVELOPMENT_BOOT")
            .context("Missing development server identity.")?;
        let dev: Self =
            serde_json::from_str(&record).context("Invalid development server identity.")?;
        dev.validate(endpoint.origin())?;
        Ok(Some(dev))
    }

    fn validate(&self, origin: &str) -> Result<()> {
        ensure!(
            self.origin == origin
                && self.pid > 0
                && self.pid <= i32::MAX as u32
                && !self.boot_id.trim().is_empty()
                && self.boot_id.len() <= 256
                && !self.boot_id.contains(char::is_control),
            "Invalid development server identity."
        );
        Ok(())
    }

    fn matches(&self, origin: &str, health: &Health) -> bool {
        self.validate(origin).is_ok()
            && self.pid == health.process_id
            && self.boot_id == health.boot_id
    }
}

impl Client {
    pub fn worktree(port: u16, pid: u32, boot_id: String) -> Result<Self> {
        ensure!(port != 0, "Invalid development server port.");
        let origin = format!("http://127.0.0.1:{port}");
        let endpoint = Endpoint::new(&origin)?;
        let dev = Development {
            origin,
            pid,
            boot_id,
        };
        dev.validate(endpoint.origin())?;
        Self::connect(endpoint, None, false, Some(dev))
    }

    pub fn development_boot(&self) -> Option<(u32, &str)> {
        let dev = self.0.development.as_ref()?;
        Some((dev.pid, &dev.boot_id))
    }

    pub async fn verify_development_server(&self) -> Result<bool> {
        let Some(dev) = self.0.development.as_ref() else {
            return Ok(false);
        };
        let url = self.0.endpoint.url("/v1/health")?;
        let health = json(self.0.http.get(url)).await?;
        ensure!(
            dev.matches(self.base_url(), &health),
            crate::sync::IdentityMismatch
        );
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn worktree_connections_keep_their_own_boot_even_on_the_same_port() {
        let a = Client::worktree(1375, 145, "first".into()).unwrap();
        let b = Client::worktree(1375, 145, "second".into()).unwrap();
        assert_eq!(a.base_url(), "http://127.0.0.1:1375");
        assert_eq!(b.base_url(), a.base_url());
        assert_ne!(a.connection_id(), b.connection_id());
        assert_eq!(a.clone().development_boot(), Some((145, "first")));
        assert_eq!(b.development_boot(), Some((145, "second")));
        assert!(a.0.authorization.is_none());
        assert!(!a.is_remote());
        let relay = Client::remote(a.base_url(), "fixture".into()).unwrap();
        assert_eq!(relay.development_boot(), None);
        assert!(Client::worktree(0, 145, "first".into()).is_err());
        assert!(Client::worktree(1375, 0, "first".into()).is_err());
        assert!(Client::worktree(1375, 145, " ".into()).is_err());
    }

    #[test]
    fn a_live_port_or_recycled_process_is_not_proof_of_the_worktree_server() {
        let origin = "http://127.0.0.1:8000";
        let dev: Development =
            serde_json::from_value(json!({"origin":origin,"pid":23,"bootId":"this-boot"})).unwrap();
        let mut health: Health =
            serde_json::from_value(json!({"bootId":"this-boot","processId":23,"ok":true})).unwrap();
        assert!(dev.matches(origin, &health));
        assert!(!dev.matches("http://127.0.0.1:9000", &health));
        health.process_id = 24;
        assert!(!dev.matches(origin, &health));
        health.process_id = 23;
        health.boot_id = "other-boot".into();
        assert!(!dev.matches(origin, &health));
    }
}
