use super::{Content, Desk};
use desktop_core::{Client, ConnectionId, navigation::Navigation};
use desktop_inspector::{ChildAgentEvent, ChildAgents};
use gpui::{App, AppContext, Context, Entity, EntityId, Window};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Children {
    views: HashMap<EntityId, Entity<ChildAgents>>,
    bots: HashSet<(ConnectionId, String)>,
}

type AgentSource<'a> = (&'a str, &'a Client, &'a Navigation);

impl Desk {
    pub(super) fn agent_sources<'a>(&'a self, cx: &'a App) -> Vec<AgentSource<'a>> {
        self.sidebar_desks(cx)
            .filter(|desk| desk.offline.is_none() && !desk.loading)
            .map(|desk| (desk.machine.id.as_str(), &desk.client, &desk.nav))
            .collect()
    }

    pub(super) fn bot_sources_changed(&mut self, cx: &App) -> bool {
        let bots = self
            .bot_sidebar
            .read(cx)
            .bot_sessions()
            .map(|(connection, session)| (connection, session.to_owned()))
            .collect();
        if self.children.bots == bots {
            return false;
        }
        self.children.bots = bots;
        true
    }

    pub(super) fn refresh_agent_sources(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.sync_agent_pages(cx) && self.visible {
            self.show(false, w, cx);
        } else if self.visible {
            self.close_unavailable_preview(w, cx);
            self.sync_child_agents(w, cx);
            self.update_inspector(w, cx);
        }
    }

    pub(super) fn sync_child_agents(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(active) = self.layout().and_then(|layout| layout.active()) else {
            self.children.views.clear();
            return;
        };
        let mut views = Vec::new();
        active.leaves(&mut views);
        let mut next = HashMap::new();
        for id in views {
            let Some(Content::Chat(session, chat)) = self.views.get(id) else {
                continue;
            };
            let connection = chat.read(cx).connection_id();
            let Some(machine) = self.machine_for(connection) else {
                continue;
            };
            let key = chat.entity_id();
            let agents = self.children.views.get(&key).cloned().unwrap_or_else(|| {
                let agents = cx.new(|cx| ChildAgents::new(machine.id.clone(), session.clone(), cx));
                cx.subscribe_in(
                    &agents,
                    window,
                    move |desk, view, event: &ChildAgentEvent, w, cx| {
                        if desk.visible
                            && !desk.modal_open()
                            && desk.children.views.get(&key) == Some(view)
                        {
                            desk.routed_inspector_event(event.connection, &event.event, w, cx);
                        }
                    },
                )
                .detach();
                agents
            });
            let show = agents.update(cx, |children, cx| {
                children
                    .set_agent_bots(&self.bot_sidebar.read(cx).bot_sessions().collect::<Vec<_>>());
                let sources = self.agent_sources(cx);
                if children.set_sources(&sources) {
                    cx.notify();
                }
                !children.is_empty()
            });
            chat.update(cx, |chat, cx| {
                chat.set_child_agents(show.then(|| agents.clone().into()), cx)
            });
            next.insert(key, agents);
        }
        self.children.views = next;
    }
}
