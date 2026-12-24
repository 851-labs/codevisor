use super::*;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Channel {
    Stable,
    Alpha,
    #[serde(skip_serializing)]
    Development,
}

impl From<bool> for Channel {
    fn from(alpha: bool) -> Self {
        if alpha { Self::Alpha } else { Self::Stable }
    }
}

impl Channel {
    pub fn name(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Alpha => "alpha",
            Self::Development => "development",
        }
    }

    pub fn version(self, version: String, build: Option<u64>) -> String {
        if self == Self::Alpha
            && !version.contains('-')
            && let Some(build) = build
        {
            return format!("{version}-alpha.{build}");
        }
        version
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Subject {
    Server(Channel),
    Harness(String),
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Phase {
    Idle,
    Working(String, Option<f32>),
    Failed(String),
}

const OMITTED: &str = "[Sensitive output omitted]";

impl Phase {
    pub fn failed(output: Option<&str>, fallback: &str) -> Self {
        let Some(output) = output.map(str::trim).filter(|s| !s.is_empty()) else {
            return Self::Failed(fallback.to_owned());
        };
        if output.contains("PRIVATE KEY-----") {
            return Self::Failed(fallback.to_owned());
        }
        let lines = output.lines().map(diagnostic_line).collect::<Vec<_>>();
        Self::Failed(lines.join("\n"))
    }

    pub fn working(message: impl Into<String>, fraction: Option<f32>) -> Self {
        let percent = fraction
            .filter(|value| value.is_finite())
            .map(|value| value.clamp(0., 1.) * 100.);
        Self::Working(message.into(), percent)
    }

    pub fn active(&self) -> bool {
        matches!(self, Self::Working(..))
    }

    pub fn failure(&self) -> Option<&str> {
        if let Self::Failed(error) = self {
            Some(error)
        } else {
            None
        }
    }

    pub fn detail(&self, idle: String) -> String {
        match self {
            Self::Idle => idle,
            Self::Working(message, None) => message.clone(),
            Self::Working(message, Some(percent)) => format!("{message} {percent:.0}%"),
            Self::Failed(message) => {
                let reason = message
                    .lines()
                    .find(|line| !line.trim().is_empty() && *line != OMITTED)
                    .unwrap_or_default();
                if reason.is_empty() {
                    "Update failed".into()
                } else {
                    format!("Update failed: {reason}")
                }
            }
        }
    }
}

fn diagnostic_line(line: &str) -> String {
    let line: String = line
        .chars()
        .filter(|ch| !ch.is_control() || *ch == '\t')
        .collect();
    let lower = line.to_ascii_lowercase();
    let sensitive = [
        "authorization:",
        "bearer ",
        "password",
        "api_key",
        "api-key",
        "apikey",
        "token=",
        "token:",
        "token\"",
        "secret",
        "cookie:",
        "ghp_",
        "github_pat_",
        "sk-",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    let private_url = line.contains("://") && line.contains(['?', '@']);
    if sensitive || private_url {
        OMITTED.into()
    } else {
        line
    }
}

impl Version {
    pub(super) fn detail(&self) -> String {
        match (
            self.update_available,
            &self.installed_version,
            &self.latest_version,
        ) {
            (true, Some(installed), Some(latest)) => format!("{installed} → {latest}"),
            (true, None, Some(latest)) => format!("{latest} available"),
            (true, _, None) => "Update available".into(),
            (false, Some(installed), _) => installed.clone(),
            _ => "Up to date".into(),
        }
    }
}

#[derive(Clone)]
pub(super) struct Component {
    pub title: String,
    pub subject: Subject,
    pub version: Version,
    pub phase: Phase,
}

impl Component {
    pub fn available(&self) -> bool {
        self.version.update_available
    }

    pub fn matches_review(&self, selected: &Self) -> bool {
        self.available()
            && self.subject == selected.subject
            && self.title == selected.title
            && self.version == selected.version
    }

    pub fn visible(&self) -> bool {
        self.available() || self.phase != Phase::Idle
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Step {
    Idle,
    Pausing,
    Updating,
    Restarting,
    Continuing,
    Holding,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Run {
    pub state: Step,
    pub harness_ids: Vec<String>,
    pub current_harness_id: Option<String>,
    pub pausing: usize,
    pub started_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Drain {
    state: String,
    harness_ids: Option<Vec<String>>,
    started_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Pause {
    run: String,
    drain: String,
    harnesses: Vec<String>,
}

impl Pause {
    pub fn includes(&self, id: &str) -> bool {
        self.harnesses.iter().any(|h| h == id)
    }
}

impl Run {
    pub fn pause(&self, drain: &Drain) -> Option<Pause> {
        if self.state != Step::Pausing
            || drain.state != "draining"
            || self.started_at.is_empty()
            || drain.started_at.is_empty()
            || self.harness_ids.is_empty()
            || self.harness_ids.iter().any(|id| !routes::valid_id(id))
            || drain.harness_ids.as_ref() != Some(&self.harness_ids)
        {
            return None;
        }
        Some(Pause {
            run: self.started_at.clone(),
            drain: drain.started_at.clone(),
            harnesses: self.harness_ids.clone(),
        })
    }

    pub fn message(&self) -> &'static str {
        match self.state {
            Step::Pausing => "Pausing chats…",
            Step::Continuing => "Continuing chats…",
            Step::Restarting => "Restarting…",
            Step::Holding => "Waiting for the host app…",
            Step::Updating => "Updating…",
            Step::Idle => "Up to date",
        }
    }

    pub fn detail(&self) -> String {
        match (self.state, self.pausing) {
            (Step::Pausing, 1) => "Pausing 1 chat…".into(),
            (Step::Pausing, n) if n > 1 => format!("Pausing {n} chats…"),
            _ => self.message().into(),
        }
    }

    pub fn harness_status(&self, id: &str, updating: bool) -> Option<String> {
        if !self.harness_ids.iter().any(|h| h == id) {
            return None;
        }
        match self.state {
            Step::Pausing | Step::Continuing => Some(self.detail()),
            Step::Updating if self.current_harness_id.as_deref() != Some(id) && updating => {
                Some("Waiting to update…".into())
            }
            Step::Updating if self.current_harness_id.as_deref() == Some(id) && !updating => {
                Some("Updating…".into())
            }
            _ => None,
        }
    }
}

#[derive(Clone)]
pub(super) struct Pending {
    pub host: Host,
    pub version: String,
    pub build: Option<u64>,
    pub previous_report: Option<String>,
    pub started: Instant,
}

impl Pending {
    pub fn expired(&self) -> bool {
        self.started.elapsed() >= Duration::from_secs(10 * 60)
    }
}

#[derive(Default)]
pub(super) struct State {
    pub runner: Option<runner::Route>,
    pub server: Option<Component>,
    pub harnesses: Vec<Component>,
    pub harness_notices: Vec<desktop_core::sync::HarnessNotice>,
    pub run: Option<Run>,
    pub pause: Option<Pause>,
    pub checked_at: Option<String>,
    pub last_apply: Option<String>,
    pub notices: Vec<String>,
}

impl State {
    pub fn components(&self) -> impl Iterator<Item = &Component> {
        self.server.iter().chain(&self.harnesses)
    }

    pub fn summary(&self) -> UpdateSummary {
        UpdateSummary {
            server: self.server.as_ref().is_some_and(Component::available),
            harnesses: self.harnesses.iter().filter(|h| h.available()).count(),
            installing: self.in_progress(),
        }
    }

    pub fn in_progress(&self) -> bool {
        self.run.as_ref().is_some_and(|r| r.state != Step::Idle)
            || self.components().any(|c| c.phase.active())
    }

    pub fn can_install(&self) -> bool {
        (self.run.is_some() || self.runner.is_some()) && !self.in_progress()
    }

    pub fn activity(&self) -> (String, Option<f32>) {
        if let Some(Phase::Working(message, percent)) = self.server.as_ref().map(|s| &s.phase) {
            return (message.clone(), *percent);
        }
        (
            self.run
                .as_ref()
                .map(Run::detail)
                .unwrap_or_else(|| "Updating…".into()),
            None,
        )
    }

    pub fn incomplete(&self) -> bool {
        !self.notices.is_empty() || self.components().any(|c| c.phase.failure().is_some())
    }
}
