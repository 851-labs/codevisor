use super::{
    Desk, Destination, PeerAction, PeerTarget,
    ancestry::{BotPath, Page},
};
use crate::desk::workspace::is_primary;
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Session},
};
use gpui::{App, Context, Window};
use std::collections::HashMap;

#[derive(Default)]
pub(in crate::desk) struct Pages(HashMap<String, Agent>);

struct Agent {
    path: BotPath,
    connection: ConnectionId,
    pane: Pane,
}

fn presentation(primary: &Pane, home: &Page, agent: &Page, chat: &Session) -> Option<Pane> {
    if !primary.session_id()?.eq_ignore_ascii_case(&home.session)
        || primary
            .resource_server_id
            .as_ref()
            .is_some_and(|id| id != &home.server)
        || !agent.session.eq_ignore_ascii_case(&chat.id)
        || chat.is_archived
        || chat.is_detached
        || agent.server.trim().is_empty()
    {
        return None;
    }
    let mut pane = primary.clone();
    pane.resource_id = Some(chat.id.clone());
    pane.resource_server_id = (agent.server != home.server).then(|| agent.server.clone());
    pane.title = chat.title.clone();
    pane.checkout_id = None;
    pane.live_title = None;
    pane.metadata = None;
    Some(pane)
}

fn listed<'a>(nav: &'a Navigation, page: &Page) -> Option<&'a Session> {
    let chat = nav.session(&page.session)?;
    nav.project(&chat.project_id)?;
    Some(chat)
}

impl Pages {
    pub(in crate::desk) fn pane(&self, id: &str) -> Option<&Pane> {
        self.0.get(id).map(|agent| &agent.pane)
    }
}

impl Desk {
    pub(in crate::desk) fn displayed_pane(&self, id: &str) -> Option<&Pane> {
        self.bot_pages.pane(id).or_else(|| self.nav.pane(id))
    }

    pub(in crate::desk) fn presented_agent(&self) -> Option<&Pane> {
        self.bot_pages.pane(&self.main_pane()?.id)
    }

    fn page_primary(&self, path: &BotPath) -> Option<&Pane> {
        if path.home.server != self.machine.id {
            return None;
        }
        let workspace = self.nav.workspace(&path.workspace)?;
        let mut matches = self
            .nav
            .panes_for(&workspace.id)
            .filter(|pane| is_primary(workspace, pane));
        let primary = matches.next()?;
        matches.next().is_none().then_some(primary)
    }

    fn agent_page(&self, path: BotPath, cx: &App) -> Option<Agent> {
        let page = path.agents.last()?;
        let primary = self.page_primary(&path)?;
        let connection = self.session_client(Some(&page.server))?.connection_id();
        let chat = if connection == self.client.connection_id() {
            listed(&self.nav, page)?
        } else {
            let peer = self.peer(connection)?;
            let owner = peer.read(cx);
            if owner.offline.is_some() || owner.machine.id != page.server {
                return None;
            }
            listed(&owner.nav, page)?
        };
        let pane = presentation(primary, &path.home, page, chat)?;
        Some(Agent {
            path,
            connection,
            pane,
        })
    }

    pub(in crate::desk) fn sync_agent_pages(&mut self, cx: &App) -> bool {
        let mut changed = false;
        for (id, previous) in std::mem::take(&mut self.bot_pages.0) {
            let next = previous
                .path
                .agents
                .last()
                .and_then(|page| self.bot_path(&page.server, &page.session, cx))
                .filter(|path| path == &previous.path)
                .and_then(|path| self.agent_page(path, cx))
                .filter(|agent| agent.connection == previous.connection && agent.pane.id == id);
            if let Some(next) = next {
                changed |= next.pane.title != previous.pane.title;
                self.bot_pages.0.insert(id, next);
            } else {
                changed = true;
                self.views.remove(&id);
            }
        }
        changed
    }

    pub(in crate::desk) fn route_bot_page(
        &mut self,
        source: ConnectionId,
        session: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(machine) = self.machine_for(source) else {
            return false;
        };
        let Some(path) = self.bot_path(&machine.id, session, cx) else {
            return false;
        };
        if path.home.server != self.machine.id {
            if let Some(home) = self.session_client(Some(&path.home.server)) {
                self.send_to_peer(
                    PeerTarget {
                        connection: home.connection_id(),
                        action: PeerAction::BotPage {
                            source,
                            session: session.into(),
                        },
                    },
                    cx,
                );
                return true;
            }
            return false;
        }
        let Some(primary) = self.page_primary(&path) else {
            if path.agents.is_empty() {
                return false;
            }
            self.notice = Some("The bot conversation isn’t available yet.".into());
            self.refresh();
            cx.notify();
            return true;
        };
        let id = primary.id.clone();
        let target = Destination {
            workspace: path.workspace.clone(),
            pane: id.clone(),
        };
        if path.agents.is_empty() {
            if self.bot_pages.0.remove(&id).is_some() {
                self.views.remove(&id);
            }
        } else if !self
            .bot_pages
            .0
            .get(&id)
            .is_some_and(|page| page.path == path && page.connection == source)
        {
            let Some(agent) = self
                .agent_page(path, cx)
                .filter(|page| page.connection == source)
            else {
                self.notice = Some("Couldn’t open the agent’s project on this machine.".into());
                cx.notify();
                return true;
            };
            self.bot_pages.0.insert(id.clone(), agent);
            self.views.remove(&id);
        }
        let tool = self.pending_tool.take().filter(|(chat, _)| chat == session);
        self.navigate(Some(target), w, cx);
        self.pending_tool = tool;
        self.reveal_task(w, cx);
        true
    }

    pub(in crate::desk) fn close_agent_page(
        &mut self,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(id) = self.presented_agent().map(|pane| pane.id.clone()) else {
            return false;
        };
        self.bot_pages.0.remove(&id);
        self.views.remove(&id);
        self.select_pane(&id, w, cx);
        true
    }
}

#[cfg(test)]
mod tests;
