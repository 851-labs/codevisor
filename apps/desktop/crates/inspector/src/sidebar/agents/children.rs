use super::{AgentHost, Agents, Client, ConnectionId, InspectorEvent, Navigation, Route, sources};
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

    pub fn set_agent_bots(&mut self, bots: &[(ConnectionId, &str)]) {
        self.agents.bots.set(bots);
    }

    pub fn set_sources(&mut self, sources: &[(&str, &Client, &Navigation)]) -> bool {
        let (next, _) = sources::resolve(
            &self.server,
            Some(&self.session),
            None,
            sources,
            &self.agents.bots,
        );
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
        cx.emit(route.event(event));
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
    use crate::sidebar::agents::{
        Target,
        tests::{chat, client},
    };
    use serde_json::json;

    fn pill() -> ChildAgents {
        ChildAgents {
            server: "desk".into(),
            session: "root".into(),
            agents: Agents::default(),
            open: false,
            error: None,
        }
    }

    #[test]
    fn refreshing_an_open_pill_keeps_it_open_until_the_last_child_disappears() {
        let mut pill = pill();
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

    #[test]
    fn a_peer_helper_uses_its_own_bot_roster_and_loses_controls_on_withdrawal() {
        let mut pill = pill();
        let (desk, peer) = (client(), client());
        let local = Navigation {
            sessions: vec![chat("root", "")],
            ..Default::default()
        };
        let mut bot = chat("bot", "");
        bot.created_by_agent_id = None;
        let remote = Navigation {
            projects: vec![
                serde_json::from_value(json!({
                    "id":"project", "name":"Bot", "isBot":true, "locations":[]
                }))
                .unwrap(),
            ],
            sessions: vec![bot, chat("helper", "")],
            ..Default::default()
        };
        let sources = [("desk", &desk, &local), ("peer", &peer, &remote)];
        pill.set_agent_bots(&[(desk.connection_id(), "bot")]);
        assert!(pill.set_sources(&sources));
        assert_eq!(pill.agents.children[0].route.target, Target::Unmanaged);
        pill.set_agent_bots(&[(peer.connection_id(), "BOT")]);
        assert!(pill.set_sources(&sources));
        let route = pill.agents.children[0].route.clone();
        assert_eq!(route.target, Target::Chat { can_archive: true });
        assert_eq!(route.client.connection_id(), peer.connection_id());
        pill.set_agent_bots(&[]);
        assert!(pill.set_sources(&sources));
        assert_eq!(pill.agents.children[0].route.target, Target::Unmanaged);
        assert!(pill.agents.current(&route).is_none());
    }
}
