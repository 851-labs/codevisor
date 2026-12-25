use super::{
    Desk, Destination, PeerAction, PeerTarget,
    ancestry::{BotPath, Page},
};
use crate::{desk::workspace::is_primary, layout::Layout};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Session},
};
use gpui::{App, Context, Window};
use std::collections::HashMap;

#[derive(Default)]
pub(in crate::desk) struct Pages {
    agents: HashMap<String, Agent>,
    visible: Option<(String, Layout)>,
}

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
    fn present(&mut self, page: Option<(&str, &str)>) {
        let Some((workspace, id)) = page else {
            self.visible = None;
            return;
        };
        if self
            .layout(workspace)
            .is_some_and(|layout| layout.focus == id)
        {
            return;
        }
        let mut layout = Layout::default();
        layout.reconcile([id]);
        self.visible = Some((workspace.into(), layout));
    }

    pub(in crate::desk) fn layout(&self, workspace: &str) -> Option<&Layout> {
        let (current, layout) = self.visible.as_ref()?;
        (current == workspace).then_some(layout)
    }

    pub(in crate::desk) fn pane(&self, id: &str) -> Option<&Pane> {
        self.agents.get(id).map(|agent| &agent.pane)
    }
}

impl Desk {
    pub(in crate::desk) fn showing_bot_page(&self) -> bool {
        self.state
            .selected
            .as_ref()
            .and_then(|id| self.bot_pages.layout(id))
            .is_some()
    }

    pub(in crate::desk) fn present_bot_page(&mut self, cx: &App) {
        let page = self
            .state
            .selected
            .as_deref()
            .and_then(|id| self.nav.workspace(id))
            .filter(|ws| self.bots.is_some() && !ws.is_archived)
            .and_then(|ws| self.nav.panes_for(&ws.id).find(|p| is_primary(ws, p)))
            .filter(|p| self.bot_pages.pane(&p.id).is_some() || self.thread(cx).is_some());
        self.bot_pages
            .present(page.map(|p| (p.workspace_id.as_str(), p.id.as_str())));
    }

    pub(in crate::desk) fn select_bot(
        &mut self,
        session: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.sync_agent_pages(cx);
        if let Some(path) = self.bot_path(&self.machine.id, session, cx)
            && path.agents.is_empty()
            && let Some(primary) = self.page_primary(&path)
        {
            self.navigate(
                Some(Destination {
                    workspace: path.workspace,
                    pane: primary.id.clone(),
                }),
                w,
                cx,
            );
        } else {
            self.pick_session(session, w, cx);
        }
    }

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
        if self
            .bot_sidebar
            .read(cx)
            .is_archived_on(&path.home.server, &path.home.session)
            == Some(true)
        {
            return None;
        }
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
        for (id, previous) in std::mem::take(&mut self.bot_pages.agents) {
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
                self.bot_pages.agents.insert(id, next);
            } else {
                changed = true;
                self.views.remove(&id);
            }
        }
        changed
    }

    pub(in crate::desk) fn restored_agent_page(
        &mut self,
        session: &str,
        home: &str,
        cx: &App,
    ) -> Option<Destination> {
        let ws = self.workspace()?;
        if !self.helper_home(ws, cx)?.eq_ignore_ascii_case(home) {
            return None;
        }
        let path = self.bot_path(&self.machine.id, session, cx)?;
        if path.agents.is_empty() || !path.home.session.eq_ignore_ascii_case(home) {
            return None;
        }
        let target = Destination {
            pane: self.page_primary(&path)?.id.clone(),
            workspace: path.workspace.clone(),
        };
        self.install_agent(&target.pane, self.client.connection_id(), path, cx)
            .then_some(target)
    }

    fn install_agent(&mut self, id: &str, source: ConnectionId, path: BotPath, cx: &App) -> bool {
        if self
            .bot_pages
            .agents
            .get(id)
            .is_some_and(|page| page.path == path && page.connection == source)
        {
            return true;
        }
        let Some(agent) = self
            .agent_page(path, cx)
            .filter(|page| page.connection == source && page.pane.id == id)
        else {
            return false;
        };
        self.bot_pages.agents.insert(id.to_owned(), agent);
        self.views.remove(id);
        true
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
            if self.bot_pages.agents.remove(&id).is_some() {
                self.views.remove(&id);
            }
        } else if !self.install_agent(&id, source, path, cx) {
            self.notice = Some("Couldn’t open the agent’s project on this machine.".into());
            cx.notify();
            return true;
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
        self.bot_pages.agents.remove(&id);
        self.views.remove(&id);
        self.select_pane(&id, w, cx);
        true
    }
}

#[cfg(test)]
mod tests;
