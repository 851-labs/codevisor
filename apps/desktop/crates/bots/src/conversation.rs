use crate::{mascot::Mascot, models::Selections, sections::position};
use anyhow::Result;
use chrono::DateTime;
use desktop_core::{Client, segment};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Bot {
    pub id: String,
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

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Checkout {
    pub project_id: String,
    pub folder_name: String,
}

impl Bot {
    pub fn path(&self) -> String {
        format!("/v1/bots/{}", segment(&self.id))
    }

    pub fn has_project(&self, id: &str) -> bool {
        self.projects
            .iter()
            .any(|project| project.project_id.eq_ignore_ascii_case(id))
    }

    pub async fn archive(&self, archived: bool, client: &Client) -> Result<()> {
        client
            .patch::<Bot>(&self.path(), &json!({"isArchived": archived}))
            .await?;
        Ok(())
    }
}

pub(crate) struct Conversation {
    pub bot: Bot,
    pub preview: String,
    pub activity: Activity,
    pub attention: Option<Attention>,
    pub position: String,
    pub revision: u64,
    archived_at: Option<i64>,
    agents: Agents,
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

#[derive(Clone, Copy)]
pub(crate) struct Attention {
    pub unread: bool,
    pub sequence: u64,
}

#[derive(Default, Clone, Copy)]
struct Agents {
    working: bool,
    waiting: bool,
}

#[derive(Deserialize)]
pub(crate) struct Navigation {
    sessions: Vec<Session>,
    workspaces: Vec<Workspace>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    id: String,
    sidebar_position: Option<String>,
    #[serde(default)]
    sidebar_order_revision: u64,
    created_at: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Session {
    id: String,
    is_archived: bool,
    is_detached: bool,
    created_by_agent_id: Option<String>,
    sidebar_state: String,
    action_required: bool,
    has_unread_error: bool,
    unread_count: u64,
    latest_attention_sequence: u64,
    latest_bot_message: Option<Preview>,
    talking_to_agent: bool,
    config_selections: Option<Selections>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    text: String,
    #[serde(default)]
    attachment_names: Vec<String>,
}

impl Navigation {
    /// Index a single navigation snapshot instead of making one request per bot.
    pub fn conversations(self, bots: Vec<Bot>) -> Vec<Conversation> {
        let mut agents = HashMap::<String, Agents>::new();
        let mut sessions = HashMap::new();
        for session in self.sessions {
            if let Some(owner) = &session.created_by_agent_id
                && !session.is_archived
                && !session.is_detached
            {
                let state = agents.entry(owner.to_ascii_lowercase()).or_default();
                state.working |= session.sidebar_state == "inProgress";
                state.waiting |= session.sidebar_state == "waitingForUser";
            }
            sessions.insert(session.id.to_ascii_lowercase(), session);
        }
        let mut homes: HashMap<_, _> = self
            .workspaces
            .into_iter()
            .map(|home| (home.id.to_ascii_lowercase(), home))
            .collect();

        let mut conversations: Vec<_> = bots
            .into_iter()
            .map(|bot| {
                let id = bot.session_id.to_ascii_lowercase();
                let home = homes.remove(&bot.workspace_id.to_ascii_lowercase());
                Conversation::new(
                    bot,
                    sessions.remove(&id),
                    home,
                    agents.remove(&id).unwrap_or_default(),
                )
            })
            .collect();
        conversations.sort_by(|a, b| {
            a.bot
                .is_archived
                .cmp(&b.bot.is_archived)
                .then_with(|| b.archived_at.cmp(&a.archived_at))
                .then_with(|| a.position.cmp(&b.position))
                .then_with(|| a.bot.id.cmp(&b.bot.id))
        });
        conversations
    }
}

impl Conversation {
    fn new(
        mut bot: Bot,
        session: Option<Session>,
        home: Option<Workspace>,
        agents: Agents,
    ) -> Self {
        let attention = session.as_ref().map(|session| Attention {
            unread: session.has_unread_error || session.unread_count > 0,
            sequence: session.latest_attention_sequence,
        });
        let mut session = session.unwrap_or_default();
        if let Some(selections) = session.config_selections.take() {
            bot.config_selections = selections;
        }
        let archived_at = bot.is_archived.then(|| {
            bot.archived_at
                .as_deref()
                .and_then(millis)
                .or_else(|| millis(&bot.created_at))
                .unwrap_or(i64::MIN)
        });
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
            agents,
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

    pub fn motion(&self, open: bool) -> Motion {
        if self.in_turn {
            return if self.talking_to_agent {
                Motion::Calling
            } else {
                Motion::Working
            };
        }
        if open {
            Motion::Watching
        } else if self.agents.working {
            Motion::Waiting
        } else if self.agents.waiting || !self.has_messages {
            Motion::Idle
        } else {
            Motion::Sleeping
        }
    }
}

impl Attention {
    pub async fn toggle(self, session_id: &str, client: &Client) -> Result<()> {
        let path = format!("/v1/sessions/{}", segment(session_id));
        if self.unread {
            client
                .post::<Session>(
                    &format!("{path}/read"),
                    &json!({"throughSequence": self.sequence}),
                )
                .await?;
        } else {
            client
                .post::<Session>(&format!("{path}/unread"), &json!({}))
                .await?;
        }
        Ok(())
    }
}

impl Session {
    fn activity(&self) -> Activity {
        if self.has_unread_error {
            Activity::Failed
        } else if self.action_required || self.sidebar_state == "waitingForUser" {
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
