use super::{
    AgentFamilies, AgentHost, Agents, Client, ConnectionId, InspectorEvent, Navigation, Route,
    sources,
};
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
        let changed = self.agents.replace(next);
        self.updated(changed)
    }

    pub fn set_families(&mut self, connection: ConnectionId, families: &AgentFamilies) -> bool {
        let family = families.get(&self.server, connection, &self.session);
        let changed = self.agents.apply(family, false);
        self.updated(changed)
    }

    fn updated(&mut self, changed: bool) -> bool {
        if changed && self.is_empty() {
            self.open = false;
            self.error = None;
        }
        changed
    }

    pub fn is_empty(&self) -> bool {
        self.agents.children.is_empty()
    }
}

impl AgentHost for ChildAgents {
    fn agent_list(&self) -> &Agents {
        &self.agents
    }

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
    use super::{AgentFamilies, Agents, ChildAgents, Navigation};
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
    fn shared_families_keep_live_actions_local_and_never_reactivate_withdrawn_routes() {
        let desk = client();
        let connection = desk.connection_id();
        let mut root = chat("root", "first");
        root.created_by_agent_id = Some("parent".into());
        let mut parent = chat("parent", "");
        parent.created_by_agent_id = None;
        let mut nav = Navigation {
            sessions: vec![root, parent, chat("child", "")],
            ..Default::default()
        };
        let load = |nav: &Navigation| {
            AgentFamilies::new(&[("desk", &desk, nav)], &[], &[(connection, "ROOT")])
        };
        let families = load(&nav);
        let mut first = pill();
        let mut second = pill();
        assert!(first.set_families(connection, &families));
        assert!(second.set_families(connection, &families.clone()));
        assert!(first.agents.parent.is_none());
        let original = first.agents.children[0].route.clone();
        assert!(second.agents.current(&original).is_none());
        first.open = true;
        first.agents.pending = Some(original.clone());
        assert!(!first.set_families(connection, &families));
        nav.sessions[2].title = "renamed".into();
        assert!(first.set_families(connection, &load(&nav)));
        assert!(first.agents.pending.is_some());
        assert_eq!(first.agents.current(&original).unwrap().title, "renamed");
        assert!(first.open);
        first.error = Some("expired".into());
        assert!(first.set_families(client().connection_id(), &families));
        assert!(first.is_empty() && !first.open && first.error.is_none());
        assert!(first.agents.pending.is_none());
        assert!(first.set_families(connection, &families));
        assert!(first.agents.current(&original).is_none());
        let route = first.agents.children[0].route.clone();
        first.agents.pending = Some(route.clone());
        nav.sessions[0].created_at = "recreated".into();
        assert!(first.set_families(connection, &load(&nav)));
        assert!(first.agents.current(&route).is_none());
        assert!(first.agents.pending.is_none());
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
