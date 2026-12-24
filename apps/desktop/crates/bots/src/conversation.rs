use crate::{mascot::Mascot, models::Selections, sections::position};
use anyhow::{Result, ensure};
use chrono::DateTime;
use desktop_core::{Client, segment};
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
    pub session_id: String,
    pub workspace_id: String,
    pub harness_id: String,
    #[serde(default)]
    pub config_selections: Selections,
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

#[derive(Default, Clone, Copy)]
struct Agents {
    working: bool,
    waiting: bool,
}

impl AgentActivity {
    fn record(&mut self, source: &str, session: &Session) {
        let Some(owner) = &session.created_by_agent_id else {
            return;
        };
        if session.is_archived
            || session.is_detached
            || session.server_id.as_deref().is_some_and(|id| id != source)
        {
            return;
        }
        let machine = match session.created_by_agent_machine_id.as_deref() {
            Some(machine) if valid_id(machine) => machine,
            Some(_) => return,
            None => source,
        };
        if !valid_id(owner) {
            return;
        }
        let key = qualified(machine, &owner.to_ascii_lowercase());
        let state = self.0.entry(key).or_default();
        state.working |= session.sidebar_state == "inProgress";
        state.waiting |= session.sidebar_state == "waitingForUser";
    }
}

#[derive(Clone, Deserialize)]
pub(crate) struct Navigation {
    sessions: Vec<Session>,
    workspaces: Vec<Workspace>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    id: String,
    server_id: Option<String>,
    main_session_id: Option<String>,
    sidebar_position: Option<String>,
    #[serde(default)]
    sidebar_order_revision: u64,
    created_at: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Session {
    id: String,
    server_id: Option<String>,
    workspace_id: Option<String>,
    created_by_agent_machine_id: Option<String>,
    is_archived: bool,
    is_detached: bool,
    created_by_agent_id: Option<String>,
    sidebar_state: String,
    action_required: bool,
    pending_plan_approval: bool,
    has_unread_error: bool,
    unread_count: u64,
    latest_attention_sequence: u64,
    latest_bot_message: Option<Preview>,
    talking_to_agent: bool,
    config_selections: Option<Selections>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    text: String,
    #[serde(default)]
    attachment_names: Vec<String>,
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

impl Navigation {
    pub fn verify(&self, machine: &str, bots: &[Bot]) -> Result<()> {
        let mut sessions = HashMap::new();
        let mut homes = HashMap::new();
        for bot in bots {
            sessions.insert(bot.session_id.to_ascii_lowercase(), bot);
            homes.insert(bot.workspace_id.to_ascii_lowercase(), bot);
        }
        let mut seen = HashSet::new();
        for session in &self.sessions {
            if let Some(bot) = sessions.get(&session.id.to_ascii_lowercase()) {
                ensure!(
                    seen.insert(&bot.session_id)
                        && session.server_id.as_deref().is_none_or(|id| id == machine)
                        && session
                            .workspace_id
                            .as_deref()
                            .is_none_or(|id| id.eq_ignore_ascii_case(&bot.workspace_id)),
                    "The bot session no longer matches this machine."
                );
            }
        }
        seen.clear();
        for home in &self.workspaces {
            if let Some(main) = &home.main_session_id
                && let Some(bot) = sessions.get(&main.to_ascii_lowercase())
            {
                ensure!(
                    home.id.eq_ignore_ascii_case(&bot.workspace_id),
                    "A different workspace claimed this bot session."
                );
            }
            if let Some(bot) = homes.get(&home.id.to_ascii_lowercase()) {
                ensure!(
                    seen.insert(&bot.workspace_id)
                        && home.server_id.as_deref().is_none_or(|id| id == machine)
                        && home
                            .main_session_id
                            .as_deref()
                            .is_none_or(|id| id.eq_ignore_ascii_case(&bot.session_id)),
                    "The bot workspace no longer matches this machine."
                );
            }
        }
        Ok(())
    }

    pub fn snapshot(self, machine: &str, bots: Vec<Bot>) -> Snapshot {
        let mut agents = AgentActivity::default();
        let mut sessions = HashMap::new();
        for session in self.sessions {
            agents.record(machine, &session);
            sessions.insert(session.id.to_ascii_lowercase(), session);
        }
        let mut homes: HashMap<_, _> = self
            .workspaces
            .into_iter()
            .map(|home| (home.id.to_ascii_lowercase(), home))
            .collect();

        let conversations = bots
            .into_iter()
            .map(|bot| {
                let id = bot.session_id.to_ascii_lowercase();
                let home = homes.remove(&bot.workspace_id.to_ascii_lowercase());
                Conversation::new(bot, sessions.remove(&id), home)
            })
            .collect();
        Snapshot {
            conversations,
            agents: Some(agents),
        }
    }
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

    fn new(mut bot: Bot, session: Option<Session>, home: Option<Workspace>) -> Self {
        let attention = session.as_ref().map(|session| Attention {
            unread: session.has_unread_error || session.unread_count > 0,
            sequence: session.latest_attention_sequence,
        });
        let mut session = session.unwrap_or_default();
        if let Some(selections) = session.config_selections.take() {
            bot.config_selections = selections;
        }
        let archived_at = bot.archive_time();
        let revision = home
            .as_ref()
            .map_or(1, |home| home.sidebar_order_revision.max(1));
        let created_at = home
            .as_ref()
            .map_or(&bot.created_at, |home| &home.created_at);
        let position = home
            .as_ref()
            .and_then(|w| w.sidebar_position.as_ref())
            .filter(|p| position::valid(p))
            .cloned()
            .unwrap_or_else(|| position::initial(created_at, &bot.workspace_id));

        Self {
            bot,
            position,
            revision,
            archived_at,
            attention,
            preview: session
                .latest_bot_message
                .as_ref()
                .and_then(Preview::summary)
                .unwrap_or_else(|| "No messages yet".into()),
            activity: session.activity(),
            in_turn: session.sidebar_state == "inProgress",
            talking_to_agent: session.talking_to_agent,
            has_messages: attention.is_none() || session.latest_bot_message.is_some(),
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

impl Session {
    fn activity(&self) -> Activity {
        if self.has_unread_error {
            Activity::Failed
        } else if self.action_required || self.pending_plan_approval {
            Activity::NeedsInput
        } else if self.sidebar_state == "inProgress" {
            Activity::Working
        } else {
            Activity::Idle
        }
    }
}

impl Preview {
    fn summary(&self) -> Option<String> {
        let text = self.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            return self
                .attachment_names
                .first()
                .map(|name| format!("Attachment: {name}"));
        }
        Some(text)
    }
}

fn millis(date: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(date)
        .ok()
        .map(|date| date.timestamp_millis())
}
