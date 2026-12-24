use super::{Client, json};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::env;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Development {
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
    fn matches(&self, origin: &str, health: &Health) -> bool {
        self.origin == origin
            && self.pid > 0
            && self.pid == health.process_id
            && !self.boot_id.trim().is_empty()
            && self.boot_id == health.boot_id
    }
}

impl Client {
    pub async fn verify_development_server(&self) -> Result<bool> {
        if self.is_remote()
            || env::var("CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN").as_deref() != Ok(self.base_url())
        {
            return Ok(false);
        }
        let record = env::var("CODEVISOR_DESKTOP_DEVELOPMENT_BOOT")
            .context("Missing development server identity.")?;
        let dev: Development =
            serde_json::from_str(&record).context("Invalid development server identity.")?;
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
