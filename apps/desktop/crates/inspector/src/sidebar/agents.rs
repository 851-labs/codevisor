mod actions;
mod chat;
mod children;
mod index;
mod pill;
mod placement;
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
pub use placement::{AgentWorkspace, AgentWorkspaceMenu};
use std::{collections::HashMap, rc::Rc};

#[derive(Default)]
pub(super) struct Agents {
    parent: Option<Agent>,
    children: Vec<Agent>,
    pending: Option<Rc<Route>>,
    placement: Option<AgentWorkspaceMenu>,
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

#[derive(Clone)]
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

#[derive(Clone, PartialEq)]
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

#[derive(Clone, Default)]
pub struct AgentFamilies(Rc<HashMap<ConnectionId, HashMap<String, Family>>>);

struct Family {
    owner: Rc<Inspected>,
    parent: Option<Agent>,
    children: Vec<Agent>,
}

impl AgentFamilies {
    pub fn new(
        sources: &[(&str, &Client, &Navigation)],
        bots: &[(ConnectionId, &str)],
        targets: &[(ConnectionId, &str)],
    ) -> Self {
        if targets.is_empty() {
            return Self::default();
        }
        let mut roster = Bots::default();
        roster.set(bots);
        let fleet = sources::Sources::new(sources, &roster);
        let mut families = HashMap::new();
        for &(connection, id) in targets {
            let Some(target) = fleet.target(connection, id) else {
                continue;
            };
            families
                .entry(connection)
                .or_insert_with(HashMap::new)
                .entry(id.to_ascii_lowercase())
                .or_insert_with(|| fleet.family(target, true));
        }
        Self(Rc::new(families))
    }

    fn get(&self, server: &str, connection: ConnectionId, id: &str) -> Option<&Family> {
        self.0
            .get(&connection)?
            .get(index::folded(id).as_ref())
            .filter(|family| family.owner.server == server)
    }
}

impl Inspected {
    fn matches(&self, nav: &Navigation) -> bool {
        let mut sessions = nav
            .sessions
            .iter()
            .filter(|s| s.id.eq_ignore_ascii_case(&self.id));
        let Some(session) = sessions.next() else {
            return false;
        };
        !session.is_archived
            && session.id == self.id
            && session.created_at == self.created_at
            && session
                .server_id
                .as_deref()
                .is_none_or(|server| server == self.server)
            && sessions.next().is_none()
    }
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

    pub fn update_agent_families(
        &mut self,
        server: &str,
        nav: Option<&Navigation>,
        families: &AgentFamilies,
    ) -> bool {
        let connection = self.clients.chat.connection_id();
        let family = self
            .session_id
            .as_deref()
            .and_then(|id| families.get(server, connection, id));
        let inspected = nav.filter(|nav| family.is_some_and(|family| family.owner.matches(nav)));
        let debug_changed =
            self.set_debug_source(server, inspected.unwrap_or(&Navigation::default()));
        self.agents.apply(family, true) || debug_changed
    }

    pub fn agents_changed(&mut self, cx: &mut Context<Self>) {
        if self.debug.transcript().is_none() {
            self.load_debug(cx);
        }
        cx.notify();
    }
}

impl Agents {
    fn apply(&mut self, family: Option<&Family>, include_parent: bool) -> bool {
        let parent = family
            .filter(|_| include_parent)
            .and_then(|family| family.parent.as_ref());
        let children = family.map_or(&[][..], |family| family.children.as_slice());
        if self.parent.as_ref() == parent && self.children == children {
            return false;
        }
        self.install(Self {
            parent: parent.cloned(),
            children: children.to_vec(),
            ..Default::default()
        });
        true
    }

    fn replace(&mut self, next: Self) -> bool {
        if self.parent == next.parent && self.children == next.children {
            return false;
        }
        self.install(next);
        true
    }

    fn install(&mut self, mut next: Self) {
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
            } else {
                Rc::make_mut(&mut agent.route);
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
    fn agent_list(&self) -> &Agents;
    fn agents_mut(&mut self) -> &mut Agents;
    fn dispatch(&mut self, route: &Route, event: InspectorEvent, cx: &mut Context<Self>);
    fn dismiss(&mut self, _cx: &mut Context<Self>) {}
    fn set_error(&mut self, error: Option<String>);
}

impl AgentHost for Inspector {
    fn agent_list(&self) -> &Agents {
        &self.agents
    }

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
