mod actions;
mod chat;
mod children;
mod pill;
mod sources;
#[cfg(test)]
mod tests;
mod view;

use super::clients::Scope;
use super::{Inspector, InspectorEvent};
use chat::{Bots, Chat};
pub use children::{ChildAgentEvent, ChildAgents};
use desktop_core::navigation::{Attention, Navigation, Session, Workspace};
use desktop_core::{Client, ConnectionId};
use gpui::Context;
use std::{collections::HashMap, rc::Rc};

#[derive(Default)]
pub(super) struct Agents {
    parent: Option<Agent>,
    children: Vec<Agent>,
    pending: Option<Rc<Route>>,
    bots: Bots,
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
    owner: Rc<Inspected>,
    relation: Relation,
    id: String,
    created_at: String,
    project: String,
    workspace: Option<Assignment>,
    bot: Option<String>,
    target: Target,
}

#[derive(PartialEq)]
struct Inspected {
    server: String,
    connection: ConnectionId,
    id: String,
    created_at: String,
}

#[derive(PartialEq)]
struct Assignment {
    id: String,
    created_at: String,
    main: Option<String>,
}

#[derive(Clone, Copy, PartialEq)]
enum Relation {
    Parent,
    Child,
}

impl PartialEq for Route {
    fn eq(&self, other: &Self) -> bool {
        self.server == other.server
            && self.client.connection_id() == other.client.connection_id()
            && self.owner == other.owner
            && self.relation == other.relation
            && self.id == other.id
            && self.created_at == other.created_at
            && self.project == other.project
            && self.workspace == other.workspace
            && self.bot == other.bot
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
    pub fn set_agent_bots(&mut self, bots: &[(ConnectionId, &str)]) {
        self.agents.bots.set(bots);
    }

    pub fn set_agent_sources(
        &mut self,
        server: &str,
        sources: &[(&str, &Client, &Navigation)],
        cx: &mut Context<Self>,
    ) {
        if self.update_agent_sources(server, sources) {
            self.agents_changed(cx);
        }
    }

    pub fn set_agents(&mut self, machine_id: &str, nav: &Navigation, cx: &mut Context<Self>) {
        if self.set_agent_source(machine_id, nav) {
            self.agents_changed(cx);
        }
    }

    pub fn set_agent_source(&mut self, machine_id: &str, nav: &Navigation) -> bool {
        let client = self.clients.chat.clone();
        self.update_agent_sources(machine_id, &[(machine_id, &client, nav)])
    }

    pub fn update_agent_sources(
        &mut self,
        server: &str,
        sources: &[(&str, &Client, &Navigation)],
    ) -> bool {
        let (next, inspected) = sources::resolve(
            server,
            self.session_id.as_deref(),
            Some(self.clients.chat.connection_id()),
            sources,
            &self.agents.bots,
        );
        let debug_changed =
            self.set_debug_source(server, inspected.unwrap_or(&Navigation::default()));
        self.agents.replace(next) || debug_changed
    }

    pub fn agents_changed(&mut self, cx: &mut Context<Self>) {
        if self.debug.transcript().is_none() {
            self.load_debug(cx);
        }
        cx.notify();
    }
}

impl Agents {
    fn replace(&mut self, mut next: Self) -> bool {
        if self.parent == next.parent && self.children == next.children {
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
        if self
            .pending
            .as_ref()
            .is_some_and(|route| next.current(route).is_none())
        {
            self.pending = None;
        }
        self.parent = next.parent;
        self.children = next.children;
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

    fn event(&self, event: InspectorEvent) -> ChildAgentEvent {
        ChildAgentEvent {
            connection: self.client.connection_id(),
            event,
        }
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

    fn dispatch(&mut self, route: &Route, event: InspectorEvent, cx: &mut Context<Self>) {
        if route.client.connection_id() == self.clients.chat.connection_id() {
            self.emit_scoped(Scope::Chat, event, cx);
        } else {
            cx.emit(route.event(event));
        }
    }

    fn set_error(&mut self, error: Option<String>) {
        self.errors.remove("Agent");
        if let Some(error) = error {
            self.errors.insert("Agent", error);
        }
    }
}

impl Agent {
    fn new(
        chat: Chat<'_>,
        owner: Rc<Inspected>,
        relation: Relation,
        sources: &sources::Sources<'_, '_>,
    ) -> Self {
        let (machine, client, _) = chat.source;
        let session = chat.session;
        let (target, bot) = chat.target(sources);
        let home = chat
            .workspace
            .filter(|_| matches!(target, Target::Workspace(_)));
        let title = home.map_or(session.title.as_str(), |ws| ws.name.as_str());
        let quiet = sources::creator(session).is_some();
        let runner = client.is_runner();
        let attention = session
            .attention()
            .filter(|attention| !quiet && (!runner || attention.unread));
        let project_name = chat.project.filter(|p| !p.is_bot).map(|p| p.name.as_str());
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
                relation,
                id: session.id.clone(),
                created_at: session.created_at.clone(),
                project: session.project_id.clone(),
                workspace: chat.workspace.map(|ws| Assignment {
                    id: ws.id.clone(),
                    created_at: ws.created_at.clone(),
                    main: ws.main_session_id.clone(),
                }),
                bot,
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
