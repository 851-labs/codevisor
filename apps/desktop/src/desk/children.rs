use super::{Content, Desk};
use desktop_inspector::{ChildAgentEvent, ChildAgents};
use gpui::{AppContext, Context, Entity, EntityId, Window};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Children(HashMap<EntityId, Entity<ChildAgents>>);

impl Desk {
    pub(super) fn sync_child_agents(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(active) = self.layout().and_then(|layout| layout.active()) else {
            self.children.0.clear();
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
            let agents = self.children.0.get(&key).cloned().unwrap_or_else(|| {
                let agents = cx.new(|cx| ChildAgents::new(machine.id.clone(), session.clone(), cx));
                cx.subscribe_in(
                    &agents,
                    window,
                    move |desk, view, event: &ChildAgentEvent, w, cx| {
                        if desk.visible
                            && !desk.modal_open()
                            && desk.children.0.get(&key) == Some(view)
                        {
                            desk.routed_inspector_event(event.connection, &event.event, w, cx);
                        }
                    },
                )
                .detach();
                agents
            });
            let show = agents.update(cx, |children, cx| {
                let mut sources = vec![(self.machine.id.as_str(), &self.client, &self.nav)];
                sources.extend(self.peers.iter().filter_map(|peer| {
                    let entity = peer.desk.upgrade()?;
                    let desk = entity.read(cx);
                    (desk.offline.is_none() && desk.client.connection_id() == peer.connection)
                        .then_some((desk.machine.id.as_str(), &desk.client, &desk.nav))
                }));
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
        self.children.0 = next;
    }
}
