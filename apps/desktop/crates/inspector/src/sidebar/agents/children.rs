use super::{AgentHost, Agents, Client, ConnectionId, InspectorEvent, Navigation, Route};
use gpui::{Context, EventEmitter};

pub struct ChildAgents {
    server: String,
    session: String,
    pub(super) agents: Agents,
    pub(super) open: bool,
    pub(super) error: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildAgentEvent {
    pub connection: ConnectionId,
    pub event: InspectorEvent,
}

impl EventEmitter<ChildAgentEvent> for ChildAgents {}

impl ChildAgents {
    pub fn new(server: String, session: String, _: &mut Context<Self>) -> Self {
        Self {
            server,
            session,
            agents: Agents::default(),
            open: false,
            error: None,
        }
    }

    pub fn set_sources(&mut self, sources: &[(&str, &Client, &Navigation)]) -> bool {
        let next = Agents::across(&self.server, &self.session, sources);
        if !self.agents.replace(next) {
            return false;
        }
        if self.is_empty() {
            self.open = false;
            self.error = None;
        }
        true
    }

    pub fn is_empty(&self) -> bool {
        self.agents.children.is_empty()
    }
}

impl AgentHost for ChildAgents {
    fn agents_mut(&mut self) -> &mut Agents {
        &mut self.agents
    }

    fn dispatch(&mut self, route: &Route, event: InspectorEvent, cx: &mut Context<Self>) {
        cx.emit(ChildAgentEvent {
            connection: route.client.connection_id(),
            event,
        });
    }

    fn dismiss(&mut self, cx: &mut Context<Self>) {
        self.open = false;
        cx.notify();
    }

    fn set_error(&mut self, error: Option<String>) {
        self.error = error;
    }
}

#[cfg(test)]
mod tests {
    use super::{Agents, ChildAgents, Navigation};
    use crate::sidebar::agents::tests::{chat, client};

    #[test]
    fn refreshing_an_open_pill_keeps_it_open_until_the_last_child_disappears() {
        let mut pill = ChildAgents {
            server: "desk".into(),
            session: "root".into(),
            agents: Agents::default(),
            open: false,
            error: None,
        };
        let desk = client();
        let mut nav = Navigation {
            sessions: vec![chat("root", ""), chat("child", "")],
            ..Default::default()
        };
        assert!(pill.is_empty());
        assert!(pill.set_sources(&[("desk", &desk, &nav)]));
        pill.open = true;
        assert!(!pill.set_sources(&[("desk", &desk, &nav)]));
        nav.sessions[1].sidebar_state = "inProgress".into();
        assert!(pill.set_sources(&[("desk", &desk, &nav)]));
        assert!(pill.open);
        nav.sessions[1].is_detached = true;
        assert!(pill.set_sources(&[("desk", &desk, &nav)]));
        assert!(pill.is_empty());
        assert!(!pill.open);
        assert!(!pill.set_sources(&[]));
    }
}
