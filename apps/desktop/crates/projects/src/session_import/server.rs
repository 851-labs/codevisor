use std::collections::HashSet;

use anyhow::{Context, Result, ensure};
use chrono::{DateTime, SecondsFormat};
use desktop_core::{Client, navigation::Machine, segment};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{catalog::Project, paths};

pub(super) trait Server {
    async fn snapshot(&self, project_id: &str) -> Result<Snapshot>;
    async fn harnesses(&self) -> Result<Vec<Harness>>;
    async fn agent_sessions(&self, harness: &str) -> Result<Vec<AgentSession>>;
    async fn create_session(&self, body: &Value) -> Result<()>;
}

pub(super) struct Snapshot {
    pub project: Project,
    pub known: HashSet<ChatId>,
}

#[derive(Deserialize)]
pub(super) struct Harness {
    pub id: String,
    enabled: bool,
    readiness: Readiness,
}

#[derive(Deserialize)]
struct Readiness {
    state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentSession {
    session_id: String,
    cwd: String,
    title: Option<String>,
    updated_at: Option<String>,
}

#[derive(Clone, Eq, Hash, PartialEq)]
pub(super) struct ChatId {
    harness: String,
    agent_session: String,
}

pub(super) struct Chat {
    pub id: ChatId,
    title: String,
    timestamp: Option<String>,
}

impl Server for Client {
    async fn snapshot(&self, project_id: &str) -> Result<Snapshot> {
        let (machine, navigation) = tokio::try_join!(
            self.get::<Machine>("/v1/info"),
            self.get::<Navigation>("/v1/navigation")
        )?;
        Snapshot::for_project(navigation, &machine.id, project_id)
    }

    async fn harnesses(&self) -> Result<Vec<Harness>> {
        self.get("/v1/harnesses").await
    }

    async fn agent_sessions(&self, harness: &str) -> Result<Vec<AgentSession>> {
        self.get(&format!(
            "/v1/harnesses/{}/agent-sessions",
            segment(harness)
        ))
        .await
    }

    async fn create_session(&self, body: &Value) -> Result<()> {
        self.post::<Value>("/v1/sessions", body).await?;
        Ok(())
    }
}

#[derive(Deserialize)]
pub(super) struct Navigation {
    projects: Vec<Project>,
    sessions: Vec<Session>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    server_id: String,
    harness_id: String,
    agent_session_id: Option<String>,
}

impl Snapshot {
    pub fn for_project(navigation: Navigation, machine: &str, id: &str) -> Result<Self> {
        let project = navigation
            .projects
            .into_iter()
            .find(|project| project.id.eq_ignore_ascii_case(id))
            .context("Project unavailable.")?
            .added(Some(machine), None)?;
        ensure!(
            project.machine() == Some(machine),
            "Project location unavailable."
        );
        let known = navigation
            .sessions
            .into_iter()
            .filter(|session| session.server_id == machine)
            .filter_map(|session| {
                Some(ChatId {
                    harness: session.harness_id,
                    agent_session: session.agent_session_id?,
                })
            })
            .collect();
        Ok(Self { project, known })
    }

    pub fn candidate(&mut self, harness: &str, session: AgentSession) -> Option<Chat> {
        if session.session_id.trim().is_empty()
            || !paths::same_folder(self.project.path(), &session.cwd)
        {
            return None;
        }
        let id = ChatId {
            harness: harness.to_owned(),
            agent_session: session.session_id,
        };
        if !self.known.insert(id.clone()) {
            return None;
        }
        let timestamp = session
            .updated_at
            .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
            .map(|date| date.to_utc().to_rfc3339_opts(SecondsFormat::Millis, true));
        Some(Chat {
            id,
            title: session.title.unwrap_or_else(|| "Session".into()),
            timestamp,
        })
    }
}

impl Harness {
    pub fn ready(&self) -> bool {
        self.enabled
            && self.readiness.state == "ready"
            && !matches!(self.id.trim(), "" | "." | "..")
    }
}

impl Chat {
    pub fn body(&self, project_id: &str) -> Value {
        let mut body = json!({
            "projectId": project_id,
            "harnessId": self.id.harness,
            "agentSessionId": self.id.agent_session,
            "origin": "imported",
            "title": self.title,
        });
        if let Some(timestamp) = &self.timestamp {
            body["createdAt"] = json!(timestamp);
            body["updatedAt"] = json!(timestamp);
        }
        body
    }
}
