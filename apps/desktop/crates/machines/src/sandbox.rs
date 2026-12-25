use crate::{catalog::cloud_hosted, fields::Invalid};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use url::Url;

mod review;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sandbox {
    #[serde(skip)]
    pub source: crate::sandbox_api::Source,
    #[serde(skip)]
    pause_requested: Option<DateTime<Utc>>,
    pub id: String,
    pub name: String,
    pub provider: String,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub account_id: Option<String>,
    pub project_id: String,
    pub project_name: Option<String>,
    pub repo_url: Option<String>,
    pub provider_machine_id: Option<String>,
    pub machine_id: Option<String>,
    pub device_id: Option<String>,
    pub replacing_device: Option<String>,
    #[serde(default)]
    pub previous_device_ids: Vec<String>,
    pub remote_project_id: Option<String>,
    pub platform: Option<String>,
    pub release_channel: Option<String>,
    #[serde(default)]
    pub defers_workspace: bool,
    pub workspace_id: Option<String>,
    pub workspace_name: Option<String>,
    pub workspace_opened_at: Option<String>,
    pub runner: Option<Runner>,
    pub agent: Option<serde::de::IgnoredAny>,
    pub agent_id: Option<String>,
    pub state: State,
    pub power: Option<Power>,
    pub error: Option<String>,
    pub created_at: String,
    pub created_on: Option<String>,
    pub expires_at: Option<String>,
    pub archived_at: Option<String>,
    pub last_active_at: Option<String>,
    pub clone_progress: Option<String>,
    #[serde(default)]
    pub plan: Vec<String>,
    #[serde(default)]
    pub steps: Vec<Step>,
    #[serde(default)]
    pub kept_in_cloud: bool,
    #[serde(default)]
    pub cloud_recovery: bool,
    #[serde(default)]
    pub destroy_waits_for_device: bool,
    #[serde(default)]
    pub destroying_for_archive: bool,
    #[serde(default)]
    pub placeholder_pending: bool,
    #[serde(default)]
    pub has_saved_work: bool,
    #[serde(default)]
    pub has_saved_chats: bool,
    pub work_lost: Option<String>,
    pub chats_lost: Option<String>,
    #[serde(default)]
    pub restores_workspace: bool,
    pub restore_from: Option<String>,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Runner {
    pub project_id: String,
    pub account_id: Option<String>,
}

pub(crate) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    Creating,
    Bootstrapping,
    Syncing,
    Cloning,
    Ready,
    Destroying,
    Failed,
    Archived,
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Power {
    Paused,
    Waking,
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Step {
    pub stage: String,
    pub started_at: String,
    pub ended_at: Option<String>,
}

impl Step {
    pub fn elapsed(&self, now: DateTime<Utc>) -> Option<String> {
        let start = self.started_at.parse::<DateTime<Utc>>().ok()?;
        let end = match &self.ended_at {
            Some(end) => end.parse::<DateTime<Utc>>().ok()?,
            None => now,
        };
        let seconds = (end - start).to_std().ok()?.as_secs();
        Some(match seconds {
            0 => "<1s".into(),
            1..60 => format!("{seconds}s"),
            _ => format!("{}m {:02}s", seconds / 60, seconds % 60),
        })
    }
}

#[derive(Deserialize)]
pub(crate) struct Log {
    pub lines: Vec<Line>,
}

#[derive(Deserialize)]
pub(crate) struct Line {
    pub stage: String,
    pub stream: String,
    pub line: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub id: String,
    pub name: String,
    pub repo_url: Option<String>,
    #[serde(default)]
    pub is_bot: bool,
    #[serde(default)]
    pub is_scratch: bool,
    #[serde(default)]
    pub locations: Vec<desktop_core::navigation::Location>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Launch {
    pub profile_id: String,
    pub project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restore_from: Option<String>,
}

impl Launch {
    pub fn new(profile_id: String, project: &Project, name: String) -> Result<Self, Invalid> {
        let repo_url = project
            .repo_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if repo_url.is_some_and(|url| !shareable_repo(url)) {
            return Err(Invalid::at(
                "projectId",
                "Use a repository URL without embedded credentials, query parameters or a local path.",
            ));
        }
        Ok(Self {
            profile_id,
            project_id: project.id.clone(),
            project_name: Some(project.name.clone()),
            repo_url: repo_url.map(str::to_owned),
            name: (!name.is_empty()).then_some(name),
            restore_from: None,
        })
    }
}

fn shareable_repo(raw: &str) -> bool {
    if raw.contains(['?', '#', '\\'])
        || raw.contains(char::is_whitespace)
        || raw.contains(char::is_control)
    {
        return false;
    }
    if let Ok(url) = Url::parse(raw) {
        return url.has_host()
            && url.password().is_none()
            && match url.scheme() {
                "https" | "http" | "git" => url.username().is_empty(),
                "ssh" => true,
                _ => false,
            };
    }
    raw.split_once(':').is_some_and(|(host, path)| {
        host.starts_with("git@") && host.len() > 4 && !host.contains('/') && !path.is_empty()
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lifecycle {
    Pause,
    Wake,
    Retry,
    Restore,
    Destroy,
}

impl Lifecycle {
    pub fn verb(self) -> &'static str {
        match self {
            Self::Pause => "Pause",
            Self::Wake => "Wake",
            Self::Retry => "Retry Setup",
            Self::Restore => "Restore",
            Self::Destroy => "Destroy Sandbox",
        }
    }

    pub fn warning(self) -> &'static str {
        match self {
            Self::Pause => {
                "This interrupts running tasks. Save your work before pausing. Storage charges may continue."
            }
            Self::Wake => "This starts the sandbox again. Your provider may charge for running it.",
            Self::Retry => {
                "Codevisor will try setting up this sandbox again. Your provider may charge for new resources."
            }
            Self::Restore => {
                "Codevisor will create a sandbox for the archived workspace. Your provider may charge for new resources."
            }
            Self::Destroy => {
                "This stops running tasks and destroys the sandbox. Unpushed work may be lost. This can’t be undone."
            }
        }
    }
}

impl Sandbox {
    pub fn guest_project_id(&self) -> Option<&str> {
        let Some(runner) = &self.runner else {
            return self
                .remote_project_id
                .as_deref()
                .filter(|id| !id.is_empty());
        };
        let id = runner.project_id.as_str();
        (valid_id(id)
            && self
                .remote_project_id
                .as_deref()
                .is_none_or(|other| other == id))
        .then_some(id)
    }

    pub fn uses(&self, account_id: &str) -> bool {
        self.account_id.as_deref() == Some(account_id)
            && !matches!(self.state, State::Archived | State::Failed)
    }

    pub fn active(&self) -> bool {
        self.state == State::Ready
            && self.power.is_none()
            && self.pause_requested.is_none()
            && !self.placeholder_pending
    }

    pub fn requested_pause(&mut self, now: DateTime<Utc>) {
        if self.active() {
            self.pause_requested = Some(now);
        }
    }

    pub fn reconcile(&mut self, previous: &Self, now: DateTime<Utc>) -> bool {
        if let Some(start) = previous.pause_requested
            && self.active()
            && self.id == previous.id
            && self.device_id == previous.device_id
        {
            if now - start >= chrono::Duration::minutes(2) {
                return false;
            }
            self.pause_requested = Some(start);
        }
        true
    }

    pub fn setting_up(&self) -> bool {
        matches!(
            self.state,
            State::Creating | State::Bootstrapping | State::Syncing | State::Cloning
        )
    }

    pub fn transitioning(&self) -> bool {
        self.setting_up()
            || self.state == State::Destroying
            || self.power == Some(Power::Waking)
            || self.pause_requested.is_some()
            || self.placeholder_pending
    }

    pub fn status(&self) -> &'static str {
        if self.pause_requested.is_some() {
            return "Pause requested…";
        }
        if self.placeholder_pending {
            return "Finishing archive…";
        }
        match self.state {
            State::Creating => "Creating…",
            State::Bootstrapping => "Setting up…",
            State::Syncing => "Syncing…",
            State::Cloning => "Preparing project…",
            State::Ready => match self.power {
                Some(Power::Waking) => "Waking…",
                Some(Power::Paused) => "Paused",
                Some(Power::Unknown) => "Unknown",
                None => "Ready",
            },
            State::Destroying if self.destroy_waits_for_device => "Waiting for machine…",
            State::Destroying if self.destroying_for_archive => "Archiving…",
            State::Destroying => "Destroying…",
            State::Failed => "Failed",
            State::Archived => "Archived",
            State::Unknown => "Unknown",
        }
    }

    pub fn actions(&self) -> Vec<Lifecycle> {
        use Lifecycle::*;
        if self.power == Some(Power::Unknown)
            || self.pause_requested.is_some()
            || self.placeholder_pending
        {
            return vec![];
        }
        match self.state {
            State::Unknown | State::Destroying => vec![],
            State::Archived
                if self.kept_in_cloud
                    && self.cloud_recovery
                    && self.profile_id.is_some()
                    && self.workspace_id.is_some() =>
            {
                vec![Restore]
            }
            State::Archived => vec![],
            State::Failed if self.profile_id.is_some() => vec![Retry, Destroy],
            State::Ready if self.power == Some(Power::Paused) => vec![Wake, Destroy],
            State::Ready
                if self.active()
                    && cloud_hosted(&self.provider)
                    && self
                        .created_on
                        .as_deref()
                        .is_none_or(|owner| owner == "codevisor-cloud") =>
            {
                vec![Pause, Destroy]
            }
            _ => vec![Destroy],
        }
    }

    pub fn stages(&self) -> Vec<(&str, Option<&Step>)> {
        let mut seen = std::collections::HashSet::new();
        self.plan
            .iter()
            .chain(self.steps.iter().map(|s| &s.stage))
            .filter(|stage| seen.insert(*stage))
            .map(|stage| {
                (
                    stage.as_str(),
                    self.steps.iter().rev().find(|s| s.stage == *stage),
                )
            })
            .collect()
    }
}

pub(crate) fn stage_name(stage: &str) -> &str {
    match stage {
        "tart" => "Installing Tart",
        "container" => "Installing Apple’s container tool",
        "image" => "Preparing the image",
        "create" => "Creating the sandbox",
        "boot" => "Booting the sandbox",
        "install" => "Installing Codevisor",
        "signIn" => "Signing in to Codevisor",
        "sync" => "Syncing your setup",
        "clone" => "Preparing the project",
        other => other,
    }
}
