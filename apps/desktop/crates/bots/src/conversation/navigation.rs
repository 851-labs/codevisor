mod ownership;

use super::{
    Activity, AgentActivity, Agents, Attention, Bot, Conversation, Snapshot, qualified, valid_id,
};
use anyhow::Result;
use desktop_core::navigation::{self, BotMessagePreview, ConfigSelections};
use ownership::{Id, Ownership};
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Deserialize)]
#[serde(from = "Rows")]
pub(crate) struct Navigation(Arc<Projection>);

impl PartialEq for Navigation {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.0 == other.0
    }
}

#[derive(Default, PartialEq)]
struct Projection {
    sessions: HashMap<Id, Session>,
    workspaces: HashMap<Id, Workspace>,
    agents: HashMap<Parent, Agents>,
    ownership: Ownership,
}

#[derive(PartialEq)]
pub(super) struct Session {
    pub(super) attention: Attention,
    pub(super) activity: Activity,
    pub(super) in_turn: bool,
    pub(super) talking_to_agent: bool,
    pub(super) has_messages: bool,
    pub(super) preview: Option<String>,
    pub(super) config_selections: Option<ConfigSelections>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Workspace {
    pub(super) sidebar_position: Option<String>,
    #[serde(default)]
    pub(super) sidebar_order_revision: u64,
    pub(super) created_at: String,
}

#[derive(Hash, PartialEq, Eq)]
struct Parent {
    source: Option<String>,
    machine: Option<String>,
    session: String,
}

impl Navigation {
    pub fn from_verified(nav: &desktop_core::navigation::Navigation) -> Self {
        let projects: HashSet<_> = nav
            .projects
            .iter()
            .filter(|p| p.is_bot)
            .map(|p| Id::new(&p.id))
            .collect();
        let bot_project = |id: &str| !projects.is_empty() && projects.contains(&Id::new(id));
        let mut projection = Projection::new(nav.sessions.len(), nav.workspaces.len());
        let mut homes = HashSet::new();
        for row in &nav.sessions {
            let conversation = row.latest_bot_message.is_some() || bot_project(&row.project_id);
            if conversation && let Some(home) = &row.workspace_id {
                homes.insert(Id::new(home));
            }
            projection.record_session(row.into(), conversation);
        }
        for row in &nav.workspaces {
            let id = projection.ownership.workspace(
                &row.id,
                Some(&row.server_id),
                row.main_session_id.as_deref(),
            );
            let main_is_bot = !projection.sessions.is_empty()
                && row
                    .main_session_id
                    .as_deref()
                    .is_some_and(|main| projection.sessions.contains_key(&Id::new(main)));
            if homes.contains(&id) || bot_project(&row.project_id) || main_is_bot {
                projection.workspaces.insert(
                    id,
                    Workspace {
                        sidebar_position: row.sidebar_position.clone(),
                        sidebar_order_revision: row.sidebar_order_revision.unwrap_or_default(),
                        created_at: row.created_at.clone(),
                    },
                );
            }
        }
        Self(Arc::new(projection))
    }

    pub fn verify(&self, machine: &str, bots: &[Bot]) -> Result<()> {
        self.0.ownership.verify(machine, bots)
    }

    pub fn snapshot(&self, machine: &str, bots: Vec<Bot>) -> Snapshot {
        let conversations = bots
            .into_iter()
            .map(|bot| {
                let session = self.0.sessions.get(&Id::new(&bot.session_id));
                let home = self.0.workspaces.get(&Id::new(&bot.workspace_id));
                Conversation::new(bot, session, home)
            })
            .collect();
        Snapshot {
            conversations,
            agents: Some(self.0.activity(machine)),
        }
    }
}

impl Projection {
    fn new(sessions: usize, workspaces: usize) -> Self {
        Self {
            ownership: Ownership::new(sessions, workspaces),
            ..Self::default()
        }
    }

    fn record_session(&mut self, row: SessionRow<'_>, conversation: bool) {
        let id = self.ownership.session(
            &row.id,
            row.server_id.as_deref(),
            row.workspace_id.as_deref(),
        );
        self.record_agent(&row);
        if conversation {
            self.sessions.insert(id, row.into());
        }
    }

    fn record_agent(&mut self, row: &SessionRow<'_>) {
        let Some(owner) = row.created_by_agent_id.as_deref() else {
            return;
        };
        let machine = row.created_by_agent_machine_id.as_deref();
        let state = row.sidebar_state.as_ref();
        if row.is_archived
            || row.is_detached
            || !matches!(state, "inProgress" | "waitingForUser")
            || !valid_id(owner)
            || machine.is_some_and(|id| !valid_id(id))
        {
            return;
        }
        let parent = Parent {
            source: row.server_id.as_deref().map(str::to_owned),
            machine: machine.map(str::to_owned),
            session: owner.to_ascii_lowercase(),
        };
        let agents = self.agents.entry(parent).or_default();
        agents.working |= state == "inProgress";
        agents.waiting |= state == "waitingForUser";
    }

    fn activity(&self, source: &str) -> AgentActivity {
        let mut activity = AgentActivity::default();
        for (parent, agents) in &self.agents {
            if parent.source.as_deref().is_some_and(|id| id != source) {
                continue;
            }
            let machine = parent.machine.as_deref().unwrap_or(source);
            let state = activity
                .0
                .entry(qualified(machine, &parent.session))
                .or_default();
            state.working |= agents.working;
            state.waiting |= agents.waiting;
        }
        activity
    }
}

impl From<SessionRow<'_>> for Session {
    fn from(row: SessionRow<'_>) -> Self {
        let in_turn = row.sidebar_state == "inProgress";
        Self {
            attention: Attention {
                unread: row.has_unread_error || row.unread_count > 0,
                sequence: row.latest_attention_sequence,
            },
            activity: activity(
                row.has_unread_error,
                row.action_required || row.pending_plan_approval,
                in_turn,
            ),
            in_turn,
            talking_to_agent: row.talking_to_agent,
            has_messages: row.latest_bot_message.is_some(),
            preview: row.latest_bot_message.as_deref().and_then(summary),
            config_selections: row.config_selections.map(Cow::into_owned),
        }
    }
}

fn activity(error: bool, needs_input: bool, in_turn: bool) -> Activity {
    if error {
        Activity::Failed
    } else if needs_input {
        Activity::NeedsInput
    } else if in_turn {
        Activity::Working
    } else {
        Activity::Idle
    }
}

fn summary(message: &BotMessagePreview) -> Option<String> {
    let text = message
        .text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        return message
            .attachment_names
            .first()
            .map(|name| format!("Attachment: {name}"));
    }
    Some(text)
}

#[derive(Deserialize)]
struct Rows {
    sessions: Vec<SessionRow<'static>>,
    workspaces: Vec<WorkspaceRow>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct SessionRow<'a> {
    id: Cow<'a, str>,
    server_id: Option<Cow<'a, str>>,
    workspace_id: Option<Cow<'a, str>>,
    created_by_agent_machine_id: Option<Cow<'a, str>>,
    is_archived: bool,
    is_detached: bool,
    created_by_agent_id: Option<Cow<'a, str>>,
    sidebar_state: Cow<'a, str>,
    action_required: bool,
    pending_plan_approval: bool,
    has_unread_error: bool,
    unread_count: u64,
    latest_attention_sequence: u64,
    latest_bot_message: Option<Cow<'a, BotMessagePreview>>,
    talking_to_agent: bool,
    config_selections: Option<Cow<'a, ConfigSelections>>,
}

impl<'a> From<&'a navigation::Session> for SessionRow<'a> {
    fn from(row: &'a navigation::Session) -> Self {
        Self {
            id: Cow::Borrowed(&row.id),
            server_id: row.server_id.as_deref().map(Cow::Borrowed),
            workspace_id: row.workspace_id.as_deref().map(Cow::Borrowed),
            created_by_agent_machine_id: row
                .created_by_agent_machine_id
                .as_deref()
                .map(Cow::Borrowed),
            is_archived: row.is_archived,
            is_detached: row.is_detached,
            created_by_agent_id: row.created_by_agent_id.as_deref().map(Cow::Borrowed),
            sidebar_state: Cow::Borrowed(row.display_state()),
            action_required: row.action_required,
            pending_plan_approval: row.pending_plan_approval,
            has_unread_error: row.has_unread_error,
            unread_count: row.unread_count,
            latest_attention_sequence: row.latest_attention_sequence.unwrap_or_default(),
            latest_bot_message: row.latest_bot_message.as_ref().map(Cow::Borrowed),
            talking_to_agent: row.talking_to_agent && !row.sandbox_suspended,
            config_selections: row.config_selections.as_ref().map(Cow::Borrowed),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceRow {
    id: String,
    server_id: Option<String>,
    main_session_id: Option<String>,
    #[serde(flatten)]
    workspace: Workspace,
}

impl From<Rows> for Navigation {
    fn from(rows: Rows) -> Self {
        let mut projection = Projection::new(rows.sessions.len(), rows.workspaces.len());
        for row in rows.sessions {
            projection.record_session(row, true);
        }
        for row in rows.workspaces {
            let id = projection.ownership.workspace(
                &row.id,
                row.server_id.as_deref(),
                row.main_session_id.as_deref(),
            );
            projection.workspaces.insert(id, row.workspace);
        }
        Self(Arc::new(projection))
    }
}
