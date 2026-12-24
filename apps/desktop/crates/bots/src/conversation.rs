mod navigation;
#[cfg(test)]
mod tests;

use crate::{mascot::Mascot, sections::position};
use anyhow::{Result, ensure};
use chrono::DateTime;
use desktop_core::{Client, navigation::ConfigSelections, segment};
pub(crate) use navigation::Navigation;
use navigation::{Session, Workspace};
use serde::Deserialize;
use serde_json::json;
use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Bot {
    pub id: String,
    #[serde(default)]
    pub server_id: String,
    pub name: String,
    pub symbol_name: Option<String>,
    pub mascot: Option<Mascot>,
    #[serde(default)]
    pub project_id: String,
    pub session_id: String,
    pub workspace_id: String,
    pub harness_id: String,
    #[serde(default)]
    pub config_selections: ConfigSelections,
    #[serde(default)]
    pub projects: Vec<Checkout>,
    #[serde(default)]
    pub is_archived: bool,
    pub archived_at: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Checkout {
    pub project_id: String,
    pub folder_name: String,
    #[serde(default)]
    branch: String,
    #[serde(default)]
    path: String,
}

pub(crate) fn qualified(machine: &str, id: &str) -> String {
    if machine.is_empty() {
        return id.to_owned();
    }
    format!("{machine}|{id}")
}

pub(crate) fn split_key(key: &str) -> (&str, &str) {
    key.split_once('|').unwrap_or(("", key))
}

pub(crate) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id.trim() == id
        && !id.contains(char::is_control)
        && !id.contains(['|', '/', '\\'])
}

impl Bot {
    pub fn key(&self) -> String {
        qualified(&self.server_id, &self.id)
    }

    pub fn session_key(&self) -> String {
        qualified(&self.server_id, &self.session_id)
    }

    pub fn matches(&self, key: &str) -> bool {
        let (machine, id) = split_key(key);
        machine == self.server_id && self.id.eq_ignore_ascii_case(id)
    }

    pub fn owns(&self, session: &str) -> bool {
        let (machine, id) = split_key(session);
        machine == self.server_id && self.session_id.eq_ignore_ascii_case(id)
    }

    pub fn require_current(&self, current: &Self) -> Result<()> {
        current.require_machine(&self.server_id)?;
        ensure!(
            current.id == self.id
                && current.session_id == self.session_id
                && current.workspace_id == self.workspace_id
                && current.is_archived == self.is_archived,
            "This bot changed. Refresh and try again."
        );
        Ok(())
    }

    pub fn path(&self) -> String {
        format!("/v1/bots/{}", segment(&self.id))
    }

    pub fn require_machine(&self, machine: &str) -> Result<()> {
        ensure!(
            valid_id(machine)
                && self.server_id == machine
                && valid_id(&self.id)
                && valid_id(&self.session_id)
                && valid_id(&self.workspace_id),
            "The bot could not be verified on this machine. Refresh and try again."
        );
        Ok(())
    }

    pub fn require_same_projects(&self, current: &Self) -> Result<()> {
        ensure!(
            current.id == self.id
                && current.server_id == self.server_id
                && current.session_id == self.session_id
                && current.workspace_id == self.workspace_id
                && !current.is_archived
                && current.projects == self.projects,
            "The bot or its projects changed. Reopen bot settings to review them."
        );
        Ok(())
    }

    pub fn has_project(&self, id: &str) -> bool {
        self.projects
            .iter()
            .any(|project| project.project_id.eq_ignore_ascii_case(id))
    }

    pub async fn archive(&self, archived: bool, client: &Client) -> Result<Self> {
        let updated = client
            .patch::<Bot>(&self.path(), &json!({"isArchived": archived}))
            .await?;
        ensure!(
            updated.is_archived == archived,
            "The bot archive status did not change."
        );
        let mut expected = self.clone();
        expected.is_archived = archived;
        expected.require_current(&updated)?;
        Ok(updated)
    }

    fn archive_time(&self) -> Option<i64> {
        self.is_archived.then(|| {
            self.archived_at
                .as_deref()
                .and_then(millis)
                .or_else(|| millis(&self.created_at))
                .unwrap_or(i64::MIN)
        })
    }
}

#[derive(Clone)]
pub(crate) struct Conversation {
    pub bot: Bot,
    pub preview: String,
    pub activity: Activity,
    pub attention: Option<Attention>,
    pub position: String,
    pub revision: u64,
    archived_at: Option<i64>,
    in_turn: bool,
    talking_to_agent: bool,
    has_messages: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Activity {
    Idle,
    Working,
    NeedsInput,
    Failed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Motion {
    Watching,
    Idle,
    Working,
    Calling,
    Waiting,
    Sleeping,
}

pub(crate) use desktop_core::navigation::Attention;

#[derive(Clone, Default)]
pub(crate) struct Snapshot {
    pub conversations: Vec<Conversation>,
    pub agents: Option<AgentActivity>,
}

#[derive(Clone, Default)]
pub(crate) struct AgentActivity(HashMap<String, Agents>);

#[derive(Default, Clone, Copy, PartialEq)]
struct Agents {
    working: bool,
    waiting: bool,
}

pub(crate) fn verify_bots(machine: &str, bots: &[Bot]) -> Result<()> {
    let mut ids = HashSet::new();
    let mut sessions = HashSet::new();
    let mut workspaces = HashSet::new();
    for bot in bots {
        bot.require_machine(machine)?;
        ensure!(
            ids.insert(bot.id.to_ascii_lowercase())
                && sessions.insert(bot.session_id.to_ascii_lowercase())
                && workspaces.insert(bot.workspace_id.to_ascii_lowercase()),
            "The machine returned conflicting bots."
        );
    }
    Ok(())
}

impl Conversation {
    pub fn update_bot(&mut self, bot: Bot) {
        self.archived_at = bot.archive_time();
        self.bot = bot;
    }

    pub fn compare(a: &Self, b: &Self) -> Ordering {
        a.bot
            .is_archived
            .cmp(&b.bot.is_archived)
            .then_with(|| b.archived_at.cmp(&a.archived_at))
            .then_with(|| a.position.cmp(&b.position))
            .then_with(|| a.bot.server_id.cmp(&b.bot.server_id))
            .then_with(|| a.bot.id.cmp(&b.bot.id))
    }

    fn new(mut bot: Bot, session: Option<&Session>, home: Option<&Workspace>) -> Self {
        if let Some(selections) = session.and_then(|s| s.config_selections.as_ref()) {
            bot.config_selections = selections.clone();
        }
        let archived_at = bot.archive_time();
        let revision = home.map_or(1, |home| home.sidebar_order_revision.max(1));
        let created_at = home.map_or(&bot.created_at, |home| &home.created_at);
        let position = home
            .and_then(|w| w.sidebar_position.as_ref())
            .filter(|p| position::valid(p))
            .cloned()
            .unwrap_or_else(|| position::initial(created_at, &bot.workspace_id));

        Self {
            bot,
            position,
            revision,
            archived_at,
            attention: session.map(|s| s.attention),
            preview: session
                .and_then(|s| s.preview.as_deref())
                .unwrap_or("No messages yet")
                .to_owned(),
            activity: session.map_or(Activity::Idle, |s| s.activity),
            in_turn: session.is_some_and(|s| s.in_turn),
            talking_to_agent: session.is_some_and(|s| s.talking_to_agent),
            has_messages: session.is_none_or(|s| s.has_messages),
        }
    }

    pub fn motion<'a>(
        &self,
        open: bool,
        activity: impl Iterator<Item = &'a AgentActivity>,
    ) -> Motion {
        if self.in_turn {
            return if self.talking_to_agent {
                Motion::Calling
            } else {
                Motion::Working
            };
        }
        if open {
            return Motion::Watching;
        }
        let key = qualified(
            &self.bot.server_id,
            &self.bot.session_id.to_ascii_lowercase(),
        );
        let mut waiting = false;
        for agents in activity.filter_map(|source| source.0.get(&key)) {
            if agents.working {
                return Motion::Waiting;
            }
            waiting |= agents.waiting;
        }
        if waiting || !self.has_messages {
            Motion::Idle
        } else {
            Motion::Sleeping
        }
    }
}

fn millis(date: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(date)
        .ok()
        .map(|date| date.timestamp_millis())
}
