use anyhow::{Result, bail, ensure};
use desktop_core::{Client, segment};
use reqwest::RequestBuilder;
use serde::{Deserialize, Serialize};
use serde_json::json;
use url::Url;

use super::{checkout::Plan, progress::Progress};
use crate::{
    catalog::Project,
    setup::{Base, Location},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CloneRequest {
    pub id: String,
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    worktree_base: Option<Base>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_run_location: Option<Location>,
}

impl CloneRequest {
    pub fn new(id: String, url: &str, name: &str) -> Self {
        Self {
            id,
            url: url.trim().into(),
            name: (!name.trim().is_empty()).then(|| name.trim().to_owned()),
            worktree_base: None,
            default_run_location: None,
        }
    }

    pub fn from_plan(id: String, plan: &Plan) -> Self {
        Self {
            worktree_base: plan.worktree_base.clone(),
            default_run_location: plan.default_run_location,
            ..Self::new(id, &plan.url, &plan.name)
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum CloneResponse {
    Pending {
        #[serde(rename = "cloneId")]
        id: String,
        progress: Option<Progress>,
    },
    Complete(Project),
}

#[derive(Deserialize)]
pub(super) struct Access {
    pub ok: bool,
    pub code: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AuthStatus {
    pub host: String,
    pub provider: Option<String>,
    pub cli: Option<String>,
    pub supported: bool,
    pub cli_installed: bool,
    pub signed_in: bool,
    pub copies_to_sandboxes: Option<bool>,
    pub account: Option<String>,
}

pub(super) struct Check {
    pub access: Access,
    pub status: Option<AuthStatus>,
    pub source: Option<Box<super::source::Review>>,
}

#[derive(Deserialize)]
pub(super) struct Flow {
    pub id: String,
    pub host: String,
    pub provider: Option<String>,
    #[serde(flatten)]
    pub state: Login,
}

#[derive(Deserialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Login {
    Starting {
        #[serde(default)]
        installing: bool,
    },
    Waiting {
        user_code: String,
        verification_url: String,
    },
    Complete {
        account: Option<String>,
    },
    Error {
        message: Option<String>,
    },
    Cancelled,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CloneSettings {
    pub base_folder: String,
}

pub(super) fn derived_name(url: &str) -> &str {
    let leaf = url
        .trim()
        .trim_end_matches('/')
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("");
    let name = leaf
        .get(leaf.len().saturating_sub(4)..)
        .filter(|ext| ext.eq_ignore_ascii_case(".git"))
        .map_or(leaf, |_| &leaf[..leaf.len() - 4]);
    if !name.starts_with(|c: char| c.is_ascii_alphanumeric()) {
        return "";
    }
    if name
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
    {
        name
    } else {
        ""
    }
}

fn host(url: &str) -> Option<String> {
    if url.contains("://") {
        return Url::parse(url)
            .ok()?
            .host_str()
            .map(str::to_ascii_lowercase);
    }
    let (_, location) = url.split_once('@')?;
    let (host, _) = location.split_once(':')?;
    Some(host.to_ascii_lowercase())
}

pub(super) async fn check(client: &Client, url: &str) -> Result<Check> {
    let access = probe(client, url).await?;
    Ok(details(client, url, access).await)
}

pub(super) async fn probe(client: &Client, url: &str) -> Result<Access> {
    client
        .post("/v1/projects/clone-access", &json!({ "url": url }))
        .await
}

pub(super) async fn details(client: &Client, url: &str, access: Access) -> Check {
    let status = match host(url) {
        None => None,
        Some(host) => auth_status(client, &host)
            .await
            .ok()
            .filter(|s| s.host.eq_ignore_ascii_case(&host)),
    };
    Check {
        access,
        status,
        source: None,
    }
}

pub(super) async fn auth_status(client: &Client, host: &str) -> Result<AuthStatus> {
    client
        .get(&format!("/v1/git/auth/status?host={}", segment(host)))
        .await
}

pub(super) fn verification_link(host: &str, raw: &str) -> Result<String> {
    let url = Url::parse(raw)?;
    ensure!(
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url
                .host_str()
                .is_some_and(|domain| domain.eq_ignore_ascii_case(host)),
        "The verification link doesn't match the Git host."
    );
    Ok(url.to_string())
}

pub(super) fn guidance(code: Option<&str>) -> &'static str {
    match code {
        Some("invalid_url") => "That doesn't look like a Git repository URL.",
        Some("auth_failed") => {
            "This machine has no Git credentials for this repository. Sign in or configure SSH access and try again."
        }
        Some("repo_not_found") => {
            "No repository was found at that URL. Check the address and your access."
        }
        Some("network") => {
            "The machine couldn't reach the Git host. Check its network connection and try again."
        }
        Some("disk_full") => "The machine is out of disk space.",
        Some("already_exists") => {
            "A project folder with that name already exists. Add it as a folder or choose a different project name."
        }
        Some("in_progress") => "This repository is already being set up on this machine.",
        Some("cancelled") => "Clone cancelled.",
        _ => "Couldn't access this repository. Check the URL and Git credentials on this machine.",
    }
}

pub(super) async fn clone_response(request: RequestBuilder) -> Result<CloneResponse> {
    #[derive(Deserialize)]
    struct Failure {
        code: Option<String>,
    }
    let response = request.send().await.map_err(reqwest::Error::without_url)?;
    if response.status().is_success() {
        return Ok(response.json().await?);
    }
    let status = response.status();
    let failure = response.json::<Failure>().await.ok();
    let code = failure.and_then(|failure| failure.code);
    bail!("{} ({})", guidance(code.as_deref()), status.as_u16())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clone_requests_preserve_explicit_names_and_omit_blank_names() {
        for (raw, name) in [
            (" https://example.org/a/Repo_1.git/// ", "Repo_1"),
            ("git@github.com:tool.git", "tool"),
            (
                "ssh://git@gitlab.company.test:2200/org/lib.Core.GIT",
                "lib.Core",
            ),
            ("https://example.org/a/.private.git", ""),
            ("file:///tmp/two words", ""),
            ("https://host/💡.git", ""),
            ("https://host/project.git?ref=v2", ""),
            ("", ""),
        ] {
            assert_eq!(derived_name(raw), name);
        }
        let request = CloneRequest::new(
            "job".into(),
            " git@github.com:me/repo.git ",
            " Custom name ",
        );
        assert_eq!(
            serde_json::to_value(request).unwrap(),
            json!({"id":"job","url":"git@github.com:me/repo.git","name":"Custom name"})
        );
        let unnamed = CloneRequest::new("job".into(), "file:///repo", " ");
        assert_eq!(
            serde_json::to_value(unnamed).unwrap(),
            json!({"id":"job","url":"file:///repo"})
        );
    }

    #[test]
    fn background_clone_distinguishes_transfer_progress_from_an_adopted_project() {
        let pending = serde_json::from_value::<CloneResponse>(json!({
            "cloneId":"job",
            "progress":{"stage":"receiving", "percent":50, "bytes":1500000, "bytesPerSecond":250000}
        }))
        .unwrap();
        let CloneResponse::Pending {
            id,
            progress: Some(progress),
        } = pending
        else {
            panic!("Expected a pending clone");
        };
        assert_eq!(id, "job");
        assert_eq!(progress.label(), "Receiving objects… 50%");
        assert_eq!(progress.detail().as_deref(), Some("1.5 MB · 250 KB/s"));

        let completed = serde_json::from_value::<CloneResponse>(json!({
            "id":"existing", "name":"docs", "createdAt":"2026-01-01",
            "locations":[{"folderPath":"/src/docs","isGitRepository":true}]
        }))
        .unwrap();
        let CloneResponse::Complete(project) = completed else {
            panic!("Expected the server's existing project");
        };
        let draft = crate::setup::Draft::new(project.selectable().unwrap());
        assert_eq!(draft.selection().id, "existing");
        assert!(!draft.selection().new_worktree);
    }

    #[test]
    fn sign_in_uses_the_repository_host_and_only_opens_its_https_verification_page() {
        let gitlab = host("git@GitLab.company.test:org/repo.git").unwrap();
        assert_eq!(gitlab, "gitlab.company.test");
        assert_eq!(
            host("ssh://git@github.com:22/org/one").as_deref(),
            Some("github.com")
        );
        assert_eq!(host("file:///home/user/repo"), None);
        let link = "https://gitlab.company.test/oauth/device";
        assert_eq!(verification_link(&gitlab, link).unwrap(), link);
        for invalid in [
            "http://gitlab.company.test/code",
            "https://gitlab.company.test.attacker.dev",
            "https://gitlab.company.test@evil.test/device",
            "file:///tmp/device",
        ] {
            assert!(verification_link(&gitlab, invalid).is_err());
        }
    }
}
