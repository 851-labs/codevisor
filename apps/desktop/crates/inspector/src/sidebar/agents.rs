mod actions;
mod children;
mod pill;
mod sources;
#[cfg(test)]
mod tests;
mod view;

use super::clients::Scope;
use super::{Inspector, InspectorEvent};
pub use children::{ChildAgentEvent, ChildAgents};
use desktop_core::navigation::{Attention, Navigation, Session, Workspace};
use desktop_core::{Client, ConnectionId};
use gpui::Context;
use std::{collections::HashMap, rc::Rc};

#[derive(Default, PartialEq)]
pub(super) struct Agents {
    parent: Option<Agent>,
    children: Vec<Agent>,
    pending: Option<Rc<Route>>,
}

#[derive(Clone, PartialEq)]
struct Agent {
    route: Rc<Route>,
    title: String,
    subtitle: String,
    harness: String,
    working: bool,
    mark: Mark,
    pull_request: Option<Badge>,
    attention: Option<Attention>,
}

struct Route {
    server: String,
    client: Client,
    owner: ConnectionId,
    id: String,
    workspace: Option<String>,
    target: Target,
}

impl PartialEq for Route {
    fn eq(&self, other: &Self) -> bool {
        self.server == other.server
            && self.client.connection_id() == other.client.connection_id()
            && self.owner == other.owner
            && self.id == other.id
            && self.workspace == other.workspace
            && self.target == other.target
    }
}

#[derive(Clone, PartialEq)]
struct Badge {
    number: u64,
    state: desktop_core::navigation::PullRequestState,
    draft: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Mark {
    Working,
    Input,
    Waiting,
    Error,
    Unread,
    Harness,
}

#[derive(Clone, PartialEq, Debug)]
enum Target {
    Unmanaged,
    Workspace(String),
    Chat { can_archive: bool },
}

impl Inspector {
    pub fn set_agents(&mut self, machine_id: &str, nav: &Navigation, cx: &mut Context<Self>) {
        if self.set_agent_source(machine_id, nav) {
            if self.debug.transcript().is_none() {
                self.load_debug(cx);
            }
            cx.notify();
        }
    }

    pub fn set_agent_source(&mut self, machine_id: &str, nav: &Navigation) -> bool {
        let source = (machine_id, &self.clients.chat, nav);
        let next = Agents::related(source, self.session_id.as_deref());
        let debug_changed = self.set_debug_source(machine_id, nav);
        self.agents.replace(next) || debug_changed
    }
}

impl Agents {
    fn replace(&mut self, mut next: Self) -> bool {
        next.pending = self.pending.clone();
        if *self == next {
            return false;
        }
        let previous: HashMap<_, _> = self
            .parent
            .iter()
            .chain(&self.children)
            .map(|agent| (agent.route.key(), &agent.route))
            .collect();
        for agent in next.parent.iter_mut().chain(&mut next.children) {
            if let Some(&current) = previous.get(&agent.route.key())
                && current == &agent.route
            {
                agent.route = current.clone();
            }
        }
        if next
            .pending
            .as_ref()
            .is_some_and(|route| next.current(route).is_none())
        {
            next.pending = None;
        }
        *self = next;
        true
    }

    fn current(&self, route: &Rc<Route>) -> Option<&Agent> {
        self.parent
            .iter()
            .chain(&self.children)
            .find(|agent| Rc::ptr_eq(&agent.route, route))
    }
}

impl Route {
    fn key(&self) -> (ConnectionId, &str) {
        (self.client.connection_id(), self.id.as_str())
    }
}

trait AgentHost: Sized + 'static {
    fn agents_mut(&mut self) -> &mut Agents;
    fn dispatch(&mut self, route: &Route, event: InspectorEvent, cx: &mut Context<Self>);
    fn dismiss(&mut self, _cx: &mut Context<Self>) {}
    fn set_error(&mut self, error: Option<String>);
}

impl AgentHost for Inspector {
    fn agents_mut(&mut self) -> &mut Agents {
        &mut self.agents
    }

    fn dispatch(&mut self, _: &Route, event: InspectorEvent, cx: &mut Context<Self>) {
        self.emit_scoped(Scope::Chat, event, cx);
    }

    fn set_error(&mut self, error: Option<String>) {
        self.errors.remove("Agent");
        if let Some(error) = error {
            self.errors.insert("Agent", error);
        }
    }
}

fn main_chat(nav: &Navigation, workspace: &Workspace, session: &Session) -> bool {
    workspace
        .main_session_id
        .as_deref()
        .or_else(|| nav.panes_for(&workspace.id).find_map(|p| p.session_id()))
        .is_some_and(|id| id.eq_ignore_ascii_case(&session.id))
}

impl Agent {
    fn new(source: sources::Source<'_>, owner: ConnectionId, session: &Session) -> Option<Self> {
        let (machine, _, nav) = source;
        if session.is_archived || session.id.is_empty() {
            return None;
        }
        let pane = nav.pane_for_session(&session.id);
        if pane
            .and_then(|p| p.resource_server_id.as_deref())
            .is_some_and(|server| server != machine)
        {
            return None;
        }
        let assigned = pane
            .map(|p| p.workspace_id.as_str())
            .or(session.workspace_id.as_deref());
        if let (Some(id), Some(owner)) = (assigned, session.workspace_id.as_deref())
            && !id.eq_ignore_ascii_case(owner)
        {
            return None;
        }
        let workspace = match assigned {
            Some(id) => Some(nav.workspace(id)?),
            None => nav.workspaces.iter().find(|w| {
                w.main_session_id
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&session.id))
            }),
        };
        if workspace.is_some_and(|w| w.is_archived || w.server_id != machine) {
            return None;
        }
        Some(Self::details(source, owner, session, workspace))
    }

    fn details(
        (machine, client, nav): sources::Source<'_>,
        owner: ConnectionId,
        session: &Session,
        workspace: Option<&Workspace>,
    ) -> Self {
        let home = workspace.filter(|w| main_chat(nav, w, session));
        let project = nav.project(home.map_or(&session.project_id, |w| &w.project_id));
        let (target, title) = match home {
            _ if project.is_some_and(|p| p.is_bot) => (Target::Unmanaged, &session.title),
            Some(ws) => (Target::Workspace(ws.id.clone()), &ws.name),
            None => {
                let can_archive = session.workspace_id.is_none()
                    || workspace.is_some_and(|ws| ws.main_session_id.is_some());
                (Target::Chat { can_archive }, &session.title)
            }
        };
        let quiet = sources::creator(session).is_some();
        let runner = client.is_runner();
        let attention = session
            .attention()
            .filter(|attention| !quiet && (!runner || attention.unread));
        let title = title.as_str();
        let project_name = project.filter(|p| !p.is_bot).map(|p| p.name.as_str());
        let handle = home
            .map(|w| w.handle.as_str())
            .filter(|name| *name != title);
        let pull_request = home
            .and_then(|w| w.git.as_ref())
            .and_then(|git| git.pull_request.as_ref());
        Self {
            route: Rc::new(Route {
                server: machine.to_owned(),
                client: client.clone(),
                owner,
                id: session.id.clone(),
                workspace: workspace.map(|ws| ws.id.clone()),
                target: if runner { Target::Unmanaged } else { target },
            }),
            title: title.to_owned(),
            subtitle: subtitle(session, project_name, handle),
            harness: session.harness_id.clone(),
            working: session.sidebar_state == "inProgress",
            mark: Mark::for_chat(session, quiet),
            attention,
            pull_request: pull_request.map(|pr| Badge {
                number: pr.number,
                state: pr.state,
                draft: pr.is_draft,
            }),
        }
    }
}

fn subtitle(session: &Session, project: Option<&str>, handle: Option<&str>) -> String {
    let status = match session.sidebar_state.as_str() {
        "waitingForUser" => Some("Needs Input"),
        "inProgress" => Some("Working"),
        "errored" => Some("Failed"),
        _ => None,
    };
    let mut parts = Vec::new();
    for part in [status, project, handle].into_iter().flatten() {
        if !part.is_empty() && !parts.contains(&part) {
            parts.push(part);
        }
    }
    parts.join(" · ")
}

impl Mark {
    fn for_chat(session: &Session, quiet: bool) -> Self {
        match session.sidebar_state.as_str() {
            "waitingForUser" => Self::Input,
            "errored" => Self::Error,
            _ if !quiet && session.has_unread_error => Self::Error,
            "inProgress" => Self::Working,
            _ if quiet => Self::Harness,
            "unread" => Self::Unread,
            _ if session.unread_count > 0 => Self::Unread,
            _ => Self::Harness,
        }
    }
}
