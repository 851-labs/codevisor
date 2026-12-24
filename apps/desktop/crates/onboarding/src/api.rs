use anyhow::{Result, ensure};
use desktop_core::{Client, ConnectionId, segment};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRunStatus {
    pub(crate) state: State,
    pub(crate) harnesses: Option<Vec<Found>>,
    #[serde(default)]
    pub(crate) projects: Vec<Found>,
    #[serde(default, deserialize_with = "pending_folders")]
    pub(crate) folders: Vec<Folder>,
    pub(crate) claude_code_login: Option<Login>,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum State {
    NotApplicable,
    Running,
    Done,
    Failed,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Found {
    pub name: String,
}

#[derive(Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub(crate) struct Folder {
    pub id: String,
    pub name: String,
    pub path: String,
    pub projects: Vec<String>,
    #[serde(skip)]
    pub ambiguous: bool,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
pub(crate) struct Login {
    pub email: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Answer {
    pub(crate) connection: ConnectionId,
    pub(crate) choice: Choice,
    pub(crate) sequence: u64,
}

#[derive(Clone, PartialEq, Eq)]
pub enum Choice {
    Folder { id: String, access: Access },
    ClaudeCode(LoginChoice),
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    Allow,
    Decline,
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LoginChoice {
    Transfer,
    SignIn,
    NotNow,
}

#[derive(Default)]
pub struct SeenQuestions {
    folders: HashSet<String>,
    login: bool,
}

impl SeenQuestions {
    pub fn observe(&mut self, status: &FirstRunStatus) -> bool {
        let next = Self::from(status);
        let fresh = (next.login && !self.login) || !next.folders.is_subset(&self.folders);
        *self = next;
        fresh
    }

    pub(crate) fn keep_late_questions(&self, latest: &FirstRunStatus, reply: &mut FirstRunStatus) {
        if !self.login && latest.claude_code_login.is_some() {
            reply.claude_code_login = latest.claude_code_login.clone();
        }
        for folder in &latest.folders {
            if !self.folders.contains(&folder.id)
                && !reply.folders.iter().any(|item| item.id == folder.id)
            {
                reply.folders.push(folder.clone());
            }
        }
    }
}

impl From<&FirstRunStatus> for SeenQuestions {
    fn from(status: &FirstRunStatus) -> Self {
        Self {
            folders: status
                .folders
                .iter()
                .map(|folder| folder.id.clone())
                .collect(),
            login: status.claude_code_login.is_some(),
        }
    }
}

impl FirstRunStatus {
    pub async fn load(client: &Client) -> Result<Self> {
        client.get("/v1/first-run").await
    }

    pub fn is_running(&self) -> bool {
        self.state == State::Running
    }

    pub fn is_new_install(&self) -> bool {
        matches!(self.state, State::Running | State::Failed) || self.harnesses.is_some()
    }

    pub fn has_questions(&self) -> bool {
        !self.folders.is_empty() || self.claude_code_login.is_some()
    }
}

impl Answer {
    pub fn connection(&self) -> ConnectionId {
        self.connection
    }

    pub fn choice(&self) -> &Choice {
        &self.choice
    }

    pub async fn send(&self, client: &Client) -> Result<FirstRunStatus> {
        let (path, body) = self.request(client)?;
        client.post(&path, &body).await
    }

    pub(crate) fn request(&self, client: &Client) -> Result<(String, Value)> {
        ensure!(
            !client.is_remote() && self.connection == client.connection_id(),
            "This question belongs to a different local connection."
        );
        Ok(match &self.choice {
            Choice::Folder { id, access } => {
                ensure!(valid_folder(id), "Invalid folder identifier.");
                (
                    format!("/v1/first-run/folders/{}", segment(id)),
                    json!({ "access": access }),
                )
            }
            Choice::ClaudeCode(choice) => (
                "/v1/first-run/claude-code-login".into(),
                json!({ "choice": choice }),
            ),
        })
    }
}

impl Folder {
    pub(crate) fn is_volume(&self) -> bool {
        self.id.starts_with("volume:")
    }

    pub(crate) fn can_allow(&self) -> bool {
        !self.ambiguous
            && readable(&self.name)
            && readable(&self.path)
            && self.projects.iter().all(|project| readable(project))
    }
}

fn pending_folders<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Folder>, D::Error> {
    let mut folders: Vec<Folder> = Vec::new();
    let mut positions = HashMap::new();
    for folder in Vec::<Folder>::deserialize(deserializer)? {
        if !valid_folder(&folder.id) {
            continue;
        }
        let index = *positions.entry(folder.id.clone()).or_insert(folders.len());
        if let Some(previous) = folders.get_mut(index) {
            if *previous != folder {
                previous.ambiguous = true;
            }
        } else {
            folders.push(folder);
        }
    }
    Ok(folders)
}

fn valid_folder(id: &str) -> bool {
    readable(id) && !matches!(id.trim(), "." | "..")
}

pub(crate) fn readable(value: &str) -> bool {
    !value.trim().is_empty()
        && !value.chars().any(|character| {
            character.is_control()
                || matches!(character, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

#[cfg(test)]
mod question_tests {
    use super::*;

    fn status(ids: &[&str], email: Option<&str>) -> FirstRunStatus {
        let folders: Vec<Value> = ids
            .iter()
            .map(|id| json!({"id":id,"name":"Code","path":"unused","projects":[]}))
            .collect();
        serde_json::from_value(json!({
            "state": "done", "harnesses": [], "folders":folders,
            "claudeCodeLogin": email.map(|email| json!({"email":email})),
        }))
        .unwrap()
    }

    #[test]
    fn repeat_updates_after_dismissal_only_surface_new_questions() {
        let mut history = SeenQuestions::default();
        let invalid = status(&["", ".", "..", "\n", "invalid\u{0000}"], None);
        assert!(!invalid.has_questions());
        assert!(!history.observe(&invalid));
        assert!(history.observe(&status(&["a", "b"], None)));
        assert!(!history.observe(&status(&["b", "a", "a"], None)));
        assert!(!history.observe(&status(&["b"], None)));
        assert!(history.observe(&status(&["c"], None)));
        assert!(history.observe(&status(&["c"], Some("one@example.invalid"))));
        assert!(!history.observe(&status(&[], Some("two@example.invalid"))));
        assert!(!history.observe(&status(&[], None)));
        assert!(history.observe(&status(&[], Some("one@example.invalid"))));
    }
}
