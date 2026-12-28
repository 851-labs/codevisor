mod status;
use super::Desk;
use crate::desk::workspace::terminal_key;
use desktop_core::{
    ConnectionId,
    navigation::{AgentPaneStatus, Navigation, Pane, Session, Workspace},
};
pub(super) use status::{Status, StatusIndex};
use std::{borrow::Cow, collections::HashMap};

#[derive(Clone, Copy)]
pub(in crate::desk) enum WorkspaceActivity<'a> {
    Chat(&'a Session),
    WorkingTerminal,
    Empty,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum LeadingIcon<H> {
    Symbol(Status),
    Indicator(AgentPaneStatus),
    Harness(H),
    WorkingTerminal,
    Workspace,
}

pub(super) fn quiet(chat: &Session) -> bool {
    !chat.is_detached
        && chat.created_by_agent_id.is_some()
        && chat.created_by_agent_machine_id.is_some()
}

impl<'a> LeadingIcon<&'a str> {
    pub(super) fn owned(self) -> LeadingIcon<String> {
        match self {
            Self::Symbol(status) => LeadingIcon::Symbol(status),
            Self::Indicator(status) => LeadingIcon::Indicator(status),
            Self::Harness(id) => LeadingIcon::Harness(id.to_owned()),
            Self::WorkingTerminal => LeadingIcon::WorkingTerminal,
            Self::Workspace => LeadingIcon::Workspace,
        }
    }

    fn chat(chat: &'a Session, status: Option<Status>) -> Self {
        let quiet = quiet(chat);
        let unread = !quiet && chat.unread_count > 0;
        if let Some(status) = status
            && status.replaces_leading_icon(unread)
        {
            return Self::Symbol(status);
        }

        let indicator = if quiet { None } else { chat.pane_status() };
        match indicator {
            Some(AgentPaneStatus::Unread) | None if status.is_some_and(Status::is_animated) => {
                Self::Indicator(AgentPaneStatus::Working)
            }
            Some(indicator) => Self::Indicator(indicator),
            None => Self::Harness(&chat.harness_id),
        }
    }
}

impl<'a> WorkspaceActivity<'a> {
    pub(super) fn leading_icon(self, status: Option<Status>) -> LeadingIcon<&'a str> {
        match self {
            Self::Chat(chat) => LeadingIcon::chat(chat, status),
            Self::WorkingTerminal => LeadingIcon::WorkingTerminal,
            Self::Empty => LeadingIcon::Workspace,
        }
    }

    #[cfg(test)]
    pub(super) fn state(self) -> Option<&'a str> {
        match self {
            Self::Chat(session) => Some(session.display_state()),
            Self::WorkingTerminal => Some("inProgress"),
            Self::Empty => None,
        }
    }
}

#[derive(Default)]
struct Candidates<'a> {
    chats: Vec<&'a Pane>,
    working: Vec<&'a Pane>,
    closed: Option<&'a Session>,
}

pub(in crate::desk) struct ActivityIndex<'a> {
    sessions: HashMap<Cow<'a, str>, Option<&'a Session>>,
    workspaces: HashMap<Cow<'a, str>, Candidates<'a>>,
    children: Vec<&'a Session>,
}

fn key(id: &str) -> Cow<'_, str> {
    if id.bytes().any(|c| c.is_ascii_uppercase()) {
        Cow::Owned(id.to_ascii_lowercase())
    } else {
        Cow::Borrowed(id)
    }
}

impl<'a> ActivityIndex<'a> {
    pub(in crate::desk) fn new(nav: &'a Navigation) -> Self {
        let mut index = Self {
            sessions: HashMap::with_capacity(nav.sessions.len()),
            workspaces: HashMap::with_capacity(nav.workspaces.len()),
            children: Vec::new(),
        };
        for session in &nav.sessions {
            index
                .sessions
                .entry(key(&session.id))
                .and_modify(|s| *s = None)
                .or_insert(Some(session));
            if session.created_by_agent_id.is_some()
                && !session.is_archived
                && !session.is_detached
                && !session.sandbox_suspended
            {
                index.children.push(session);
            }
            if !session.is_archived
                && let Some(ws) = &session.workspace_id
            {
                index
                    .workspaces
                    .entry(key(ws))
                    .or_default()
                    .closed
                    .get_or_insert(session);
            }
        }
        for pane in &nav.panes {
            if pane.session_id().is_some() {
                index
                    .workspaces
                    .entry(key(&pane.workspace_id))
                    .or_default()
                    .chats
                    .push(pane);
            } else if pane.terminal_agent_status() == Some(AgentPaneStatus::Working) {
                index
                    .workspaces
                    .entry(key(&pane.workspace_id))
                    .or_default()
                    .working
                    .push(pane);
            }
        }
        index
    }

    pub(in crate::desk) fn session(&self, server: &str, id: &str) -> Option<&'a Session> {
        let session = self.sessions.get(key(id).as_ref()).copied().flatten()?;
        session
            .server_id
            .as_deref()
            .is_none_or(|owner| owner == server)
            .then_some(session)
    }

    pub(in crate::desk) fn for_workspace(
        &self,
        desk: &Desk,
        ws: &Workspace,
        guest: impl Fn(&str, ConnectionId, &str) -> Option<&'a Session>,
    ) -> WorkspaceActivity<'a> {
        if desk.machine.id != ws.server_id {
            return WorkspaceActivity::Empty;
        }
        self.resolve(ws, desk.sandbox_suspended, |server, id| {
            let client = desk.session_client(Some(server))?;
            guest(server, client.connection_id(), id)
        })
    }

    fn resolve(
        &self,
        ws: &Workspace,
        suspended: bool,
        guest: impl Fn(&str, &str) -> Option<&'a Session>,
    ) -> WorkspaceActivity<'a> {
        if let Some((_, chat)) =
            self.workspace_chat(ws, (), |server, id| Some(((), guest(server, id)?)))
        {
            WorkspaceActivity::Chat(chat)
        } else if !ws.is_archived
            && !suspended
            && let Some(entries) = self.workspaces.get(key(&ws.id).as_ref())
            && entries
                .working
                .iter()
                .any(|pane| terminal_key(pane, &ws.server_id).is_some())
        {
            WorkspaceActivity::WorkingTerminal
        } else {
            WorkspaceActivity::Empty
        }
    }

    pub(super) fn workspace_chat<Owner: Copy>(
        &self,
        ws: &Workspace,
        host: Owner,
        guest: impl Fn(&'a str, &str) -> Option<(Owner, &'a Session)>,
    ) -> Option<(Owner, &'a Session)> {
        if ws.is_archived {
            return None;
        }
        let empty = Candidates::default();
        let entries = self.workspaces.get(key(&ws.id).as_ref()).unwrap_or(&empty);
        let local = |id: &str| {
            self.session(&ws.server_id, id)
                .filter(|s| {
                    !s.is_archived
                        && s.workspace_id
                            .as_ref()
                            .is_none_or(|owner| owner.eq_ignore_ascii_case(&ws.id))
                })
                .map(|session| (host, session))
        };
        let resolve = |pane: &'a Pane| {
            let id = pane.session_id()?;
            match pane.resource_server_id.as_deref() {
                Some(server) if server != ws.server_id => {
                    guest(server, id).filter(|(_, session)| !session.is_archived)
                }
                _ => local(id),
            }
        };
        let main = ws.main_session_id.as_deref().and_then(|id| {
            match entries
                .chats
                .iter()
                .copied()
                .find(|p| p.session_id().is_some_and(|s| s.eq_ignore_ascii_case(id)))
            {
                Some(pane) => resolve(pane),
                None => local(id),
            }
        });
        main.or_else(|| entries.chats.iter().copied().find_map(resolve))
            .or_else(|| {
                if entries.chats.is_empty() {
                    local(&entries.closed?.id)
                } else {
                    None
                }
            })
    }
}

#[cfg(test)]
pub(super) mod tests;
