use super::{Client, Endpoint, json};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::env;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Boot {
    origin: String,
    boot_id: String,
    pid: u32,
    #[serde(skip)]
    package: Option<ServerBuild>,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerBuild {
    pub version: String,
    pub build_number: u64,
    pub source_revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    boot_id: String,
    process_id: u32,
    version: Option<String>,
    build_number: Option<u64>,
    source_revision: Option<String>,
}

impl Boot {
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
            "Invalid local server identity."
        );
        Ok(())
    }

    fn matches(&self, origin: &str, health: &Health) -> bool {
        self.validate(origin).is_ok()
            && self.pid == health.process_id
            && self.boot_id == health.boot_id
            && self.package.as_ref().is_none_or(|expected| {
                health.version.as_ref() == Some(&expected.version)
                    && health.build_number == Some(expected.build_number)
                    && health.source_revision.as_ref() == Some(&expected.source_revision)
            })
    }
}

pub(super) fn event_subscription(path: &str) -> bool {
    let Some((resource, cursor)) = path.split_once("/events/socket?since=") else {
        return false;
    };
    let session = resource
        .strip_prefix("/v1/sessions/")
        .is_some_and(|id| uuid::Uuid::try_parse(id).is_ok());
    (resource == "/v1" || session)
        && cursor
            .strip_suffix("&sync=1")
            .is_some_and(|value| value.parse::<u64>().is_ok())
}

impl Client {
    pub fn is_worktree_preview(&self) -> bool {
        self.0.read_only
    }

    pub fn read_only_worktree(port: u16, pid: u32, boot_id: String) -> Result<Self> {
        let mut client = Self::worktree(port, pid, boot_id)?;
        std::sync::Arc::get_mut(&mut client.0)
            .context("Worktree client already shared")?
            .read_only = true;
        Ok(client)
    }

    pub fn worktree(port: u16, pid: u32, boot_id: String) -> Result<Self> {
        Self::local_server(port, pid, boot_id, None)
    }

    pub fn packaged_server(
        port: u16,
        pid: u32,
        boot_id: String,
        build: ServerBuild,
    ) -> Result<Self> {
        ensure!(
            !build.version.trim().is_empty()
                && build.build_number > 0
                && !build.source_revision.trim().is_empty(),
            "Invalid server build."
        );
        Self::local_server(port, pid, boot_id, Some(build))
    }

    fn local_server(
        port: u16,
        pid: u32,
        boot_id: String,
        package: Option<ServerBuild>,
    ) -> Result<Self> {
        ensure!(port != 0, "Invalid local server port.");
        let origin = format!("http://127.0.0.1:{port}");
        let endpoint = Endpoint::new(&origin)?;
        let boot = Boot {
            origin,
            pid,
            boot_id,
            package,
        };
        boot.validate(endpoint.origin())?;
        Self::connect(endpoint, None, false, Some(boot))
    }

    pub fn is_packaged_server(&self) -> bool {
        self.0
            .local
            .as_ref()
            .is_some_and(|boot| boot.package.is_some())
    }

    pub fn local_boot(&self) -> Option<(u32, &str)> {
        let boot = self.0.local.as_ref()?;
        Some((boot.pid, &boot.boot_id))
    }

    pub fn development_boot(&self) -> Option<(u32, &str)> {
        self.local_boot().filter(|_| !self.is_packaged_server())
    }

    pub async fn verify_development_server(&self) -> Result<bool> {
        Ok(self.verify_local_server().await? && !self.is_packaged_server())
    }

    pub async fn verify_local_server(&self) -> Result<bool> {
        let Some(boot) = self.0.local.as_ref() else {
            return Ok(false);
        };
        let url = self.0.endpoint.url("/v1/health")?;
        let health = json(self.0.http.get(url)).await?;
        ensure!(
            boot.matches(self.base_url(), &health),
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
    fn preview_clone_refuses_writes_and_non_event_sockets() {
        use reqwest::Method;
        let preview = Client::read_only_worktree(1375, 145, "first".into()).unwrap();
        let client = preview.clone();
        for method in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            assert!(client.request(method, "/v1/sessions/id/read").is_err());
        }
        assert!(client.request(Method::GET, "/v1/navigation").is_ok());
        assert!(client.request(Method::HEAD, "/v1/health").is_ok());
        assert!(event_subscription("/v1/events/socket?since=10&sync=1"));
        assert!(event_subscription(
            "/v1/sessions/00000000-0000-0000-0000-000000000001/events/socket?since=10&sync=1"
        ));
        assert!(!event_subscription("/v1/terminals/key/socket"));
        assert!(!event_subscription(
            "/v1/sessions/../events/socket?since=3&sync=1"
        ));
        assert!(!event_subscription(
            "/v1/events/socket?since=3&other=1&sync=1"
        ));
        let regular = Client::worktree(1375, 145, "first".into()).unwrap();
        assert!(
            regular
                .request(Method::POST, "/v1/sessions/id/read")
                .is_ok()
        );
    }

    #[test]
    fn worktree_previews_skip_provider_discovery_and_plugin_resources() {
        use reqwest::Method;
        let preview = Client::read_only_worktree(1375, 145, "first".into()).unwrap();
        let live = Client::worktree(1375, 145, "first".into()).unwrap();
        assert!(preview.clone().is_worktree_preview());
        assert!(!live.is_worktree_preview());
        for path in [
            "/v1/mcps",
            "/v1/mcps?all=1",
            "/v1/plugins/apps/view",
            "/v1/plugins/panes/pane",
            "/v1/sessions/../mcps",
        ] {
            assert!(preview.request(Method::GET, path).is_err());
            assert!(preview.request(Method::HEAD, path).is_err());
            assert!(live.request(Method::GET, path).is_ok());
        }
        assert!(
            preview
                .request(Method::GET, "/v1/sessions/one?name=plugins")
                .is_ok()
        );
    }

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
    fn packaged_proof_does_not_authorize_development_controls_or_cloud_registration() {
        let package = ServerBuild {
            version: "dev".into(),
            build_number: 29,
            source_revision: "fixture".into(),
        };
        let client = Client::packaged_server(4310, 91, "one".into(), package).unwrap();
        assert!(client.is_packaged_server());
        assert_eq!(client.local_boot(), Some((91, "one")));
        assert_eq!(client.development_boot(), None);
        let worktree = Client::worktree(4310, 91, "one".into()).unwrap();
        assert!(!worktree.is_packaged_server());
        assert_eq!(worktree.development_boot(), client.local_boot());
        let origin = client.base_url();
        let boot = client.0.local.as_ref().unwrap();
        let report = json!({"bootId":"one","processId":91,"version":"dev","buildNumber":29,"sourceRevision":"fixture"});
        assert!(boot.matches(origin, &serde_json::from_value(report.clone()).unwrap()));
        for (key, wrong) in [
            ("bootId", json!("two")),
            ("processId", json!(92)),
            ("version", json!("other")),
            ("buildNumber", json!(30)),
            ("sourceRevision", json!("unknown")),
            ("sourceRevision", json!(null)),
        ] {
            let mut changed = report.clone();
            changed[key] = wrong;
            assert!(!boot.matches(origin, &serde_json::from_value(changed).unwrap()));
        }
    }

    #[test]
    fn a_live_port_or_recycled_process_is_not_proof_of_the_worktree_server() {
        let origin = "http://127.0.0.1:8000";
        let dev: Boot =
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
