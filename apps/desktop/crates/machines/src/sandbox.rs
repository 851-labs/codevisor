use crate::catalog::cloud_hosted;
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sandbox {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub account_id: Option<String>,
    pub project_id: String,
    pub project_name: Option<String>,
    pub machine_id: Option<String>,
    pub device_id: Option<String>,
    pub workspace_id: Option<String>,
    pub workspace_name: Option<String>,
    pub state: State,
    pub power: Option<Power>,
    pub error: Option<String>,
    pub created_at: String,
    pub expires_at: Option<String>,
    pub archived_at: Option<String>,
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
    #[serde(default)]
    pub is_bot: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Launch {
    pub profile_id: String,
    pub project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restore_from: Option<String>,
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
    pub fn uses(&self, account_id: &str) -> bool {
        self.account_id.as_deref() == Some(account_id)
            && !matches!(self.state, State::Archived | State::Failed)
    }

    pub fn active(&self) -> bool {
        self.state == State::Ready && self.power.is_none()
    }

    pub fn transitioning(&self) -> bool {
        matches!(
            self.state,
            State::Creating
                | State::Bootstrapping
                | State::Syncing
                | State::Cloning
                | State::Destroying
        ) || self.power == Some(Power::Waking)
    }

    pub fn status(&self) -> &'static str {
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
            State::Destroying => "Destroying…",
            State::Failed => "Failed",
            State::Archived => "Archived",
            State::Unknown => "Unknown",
        }
    }

    pub fn actions(&self) -> Vec<Lifecycle> {
        use Lifecycle::*;
        match self.state {
            State::Unknown | State::Destroying => vec![],
            State::Archived
                if self.kept_in_cloud && self.cloud_recovery && self.profile_id.is_some() =>
            {
                vec![Restore]
            }
            State::Archived => vec![],
            State::Failed if self.profile_id.is_some() => vec![Retry, Destroy],
            State::Ready if self.power == Some(Power::Paused) => vec![Wake, Destroy],
            State::Ready if self.active() && cloud_hosted(&self.provider) => vec![Pause, Destroy],
            _ => vec![Destroy],
        }
    }

    pub fn stages(&self) -> Vec<(&str, Option<&Step>)> {
        let mut stages: Vec<_> = self
            .plan
            .iter()
            .map(|stage| {
                (
                    stage.as_str(),
                    self.steps.iter().rev().find(|s| s.stage == *stage),
                )
            })
            .collect();
        for step in &self.steps {
            if !self.plan.contains(&step.stage) {
                stages.push((&step.stage, Some(step)));
            }
        }
        stages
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
