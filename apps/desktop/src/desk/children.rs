use super::{Content, Desk};
use desktop_core::{Client, ConnectionId, navigation::Navigation};
use desktop_inspector::{AgentFamilies, ChildAgentEvent, ChildAgents};
use gpui::{App, AppContext, Context, Entity, EntityId, Window};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Children {
    views: HashMap<EntityId, Entity<ChildAgents>>,
    bots: HashSet<(ConnectionId, String)>,
}

type AgentSource<'a> = (&'a str, &'a Client, &'a Navigation);

impl Desk {
    pub(super) fn owns_agent_list(&self, id: EntityId) -> bool {
        self.inspector
            .as_ref()
            .is_some_and(|inspector| inspector.view.entity_id() == id)
            || self
                .children
                .views
                .values()
                .any(|list| list.entity_id() == id)
    }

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
            self.update_inspector(w, cx);
        }
    }

    pub(super) fn sync_child_agents(
        &mut self,
        inspected: Option<(ConnectionId, &str)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AgentFamilies {
        let mut views = Vec::new();
        if !self.archived()
            && let Some(active) = self.layout().and_then(|layout| layout.active())
        {
            active.leaves(&mut views);
        }
        let families = {
            let targets = views
                .iter()
                .filter_map(|id| match self.views.get(*id) {
                    Some(Content::Chat(session, chat)) => {
                        Some((chat.read(cx).connection_id(), session.as_str()))
                    }
                    _ => None,
                })
                .chain(inspected)
                .collect::<Vec<_>>();
            AgentFamilies::new(
                &self.agent_sources(cx),
                &self.bot_sidebar.read(cx).bot_sessions().collect::<Vec<_>>(),
                &targets,
            )
        };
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
                let menu = super::popup::Menu::new(cx).agent_workspaces();
                let agents = cx.new(|cx| {
                    ChildAgents::new(machine.id.clone(), session.clone(), cx)
                        .with_agent_workspace_menu(menu)
                });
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
                if children.set_families(connection, &families) {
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
        families
    }
}
