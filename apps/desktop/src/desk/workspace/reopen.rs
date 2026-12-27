mod chat;
mod deleted;
mod reservation;
mod subagent;

#[cfg(test)]
mod tests;

use super::{Desk, Pane, Placement, Tab};
use crate::layout::{Layout, LocalTab, Subagent, Tree};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
};
use gpui::{App, Context, Window};
use std::sync::atomic::{AtomicU64, Ordering};
use uuid::Uuid;

const MAX_CLOSED_PER_WORKSPACE: usize = 20;

pub(in crate::desk) struct ClosedPane {
    pane: Pane,
    tab: String,
    index: usize,
    sequence: u64,
    deleted_file: Option<Box<deleted::File>>,
    chat_connection: Option<ConnectionId>,
    subagent: Option<subagent::Saved>,
    reservation: Option<reservation::Reservation>,
    plugin_owner: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum Target {
    Select(String),
    Subagent(Subagent),
    Create,
}

impl ClosedPane {
    pub(super) fn capture(desk: &Desk, pane: &Pane, cx: &App) -> Option<Self> {
        let layout = desk.state.layouts.get(&pane.workspace_id)?;
        let mut closed = Self::record(pane, layout)?;
        desk.capture_review(&mut closed.pane, cx);
        if LocalTab::is_subagent(pane) {
            let client = desk.session_client(pane.resource_server_id.as_deref())?;
            closed.subagent = Some(subagent::Saved::capture(
                pane,
                &desk.state.local_tabs,
                client.connection_id(),
                desk.views.get(&pane.id),
            )?);
        } else if reservation::placeholder(pane) {
            closed.reservation = Some(reservation::Reservation::capture(desk, pane, cx)?);
            closed.chat_connection = Some(desk.client.connection_id());
        } else if pane.session_id().is_some() {
            let client = desk.session_client(pane.resource_server_id.as_deref())?;
            closed.chat_connection = Some(client.connection_id());
        }
        closed.plugin_owner = desk.state.plugin_owners.get(&pane.id).cloned();
        Some(closed)
    }

    fn record(pane: &Pane, layout: &Layout) -> Option<Self> {
        if LocalTab::is_blank(pane) {
            return None;
        }
        if (pane.pane_type == "chat" || pane.resource_kind.as_deref() == Some("session"))
            && !reservation::placeholder(pane)
            && pane.session_id().is_none_or(|id| id.trim().is_empty())
        {
            return None;
        }
        let index = layout
            .tabs
            .iter()
            .position(|tree| tree.contains(&pane.id))?;
        static NEXT_CLOSE: AtomicU64 = AtomicU64::new(0);
        Some(Self {
            pane: pane.clone(),
            tab: layout.tab_id(&layout.tabs[index]).to_owned(),
            index,
            sequence: NEXT_CLOSE.fetch_add(1, Ordering::Relaxed),
            deleted_file: None,
            chat_connection: None,
            subagent: None,
            reservation: None,
            plugin_owner: None,
        })
    }

    fn remember(self, history: &mut Vec<Self>) {
        if history.iter().any(|saved| {
            (self.deleted_file.is_some() || saved.deleted_file.is_some())
                && super::closing::same_pane(&self.pane, &saved.pane)
        }) {
            return;
        }
        let at = history.partition_point(|saved| saved.sequence < self.sequence);
        history.insert(at, self);
        let workspace = &history[at].pane.workspace_id;
        let overflow = history
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, saved)| saved.in_workspace(workspace))
            .nth(MAX_CLOSED_PER_WORKSPACE);
        if let Some((oldest, _)) = overflow {
            history.remove(oldest);
        }
    }

    fn in_workspace(&self, workspace: &str) -> bool {
        self.pane.workspace_id.eq_ignore_ascii_case(workspace)
    }

    fn target(&self, desk: &Desk, cx: &App) -> Option<Target> {
        if let Some(file) = &self.deleted_file {
            let ws = desk.tab_workspace(&desk.workspace()?.id)?;
            return file.target(&self.pane, ws, desk.state.layouts.get(&ws.id)?, &desk.nav);
        }
        let local = LocalTab::matches(&self.pane);
        let connection = if local {
            desk.session_client(self.pane.resource_server_id.as_deref())?
                .connection_id()
        } else if self.pane.pane_type == "chat" {
            self.chat_connection?
        } else {
            return Some(Target::Create);
        };
        let owner = desk.sidebar_desk(connection, cx)?;
        if !owner.can_reopen_here() {
            return None;
        }
        if local {
            return self.subagent.as_ref()?.resolve(
                desk.workspace()?,
                &desk.state,
                &desk.nav,
                (connection, &owner.machine.id, &owner.nav),
            );
        }
        if self.reservation.is_some() {
            return Some(Target::Create);
        }
        let peers = desk
            .sidebar_desks(cx)
            .skip(1)
            .map(|peer| (peer.machine.id.as_str(), &peer.nav));
        chat::Chat::new(&self.pane, &desk.machine.id)?.resolve(
            desk.workspace()?,
            desk.layout()?,
            &desk.nav,
            (&owner.machine.id, &owner.nav),
            peers,
        )
    }

    fn tab(&self) -> Tab {
        let pane = &self.pane;
        let resource = if pane.pane_type == "terminal" && pane.provider_id == "codevisor" {
            Some(Uuid::new_v4().to_string())
        } else {
            pane.resource_id.clone()
        };
        Tab {
            kind: pane.pane_type.clone(),
            title: pane.title.clone(),
            resource,
            resource_server_id: pane.resource_server_id.clone(),
            checkout_id: pane.checkout_id.clone(),
            metadata: pane.metadata.clone(),
            provider: pane.provider_id.clone(),
            resource_kind: pane.resource_kind.clone(),
            link: None,
        }
    }

    pub(super) fn restore(self, desk: &mut Desk, pane: &Pane) {
        let Some(workspace) = desk.nav.workspace(&pane.workspace_id) else {
            return;
        };
        if !desk.can_reopen_here()
            || !available(workspace, &desk.machine.id)
            || !self.accepts(pane, &desk.machine.id)
        {
            return;
        }
        if let Some(file) = &self.deleted_file
            && !file.matches(&self.pane, workspace, &desk.nav)
        {
            return;
        }
        if let Some(connection) = self.chat_connection
            && desk
                .session_client(pane.resource_server_id.as_deref())
                .is_none_or(|client| client.connection_id() != connection)
        {
            return;
        }
        if let Some(layout) = desk.state.layouts.get_mut(&pane.workspace_id) {
            self.place(layout, &pane.id);
        }
        if pane.provider_id == "plugin-app"
            && let Some(owner) = self.plugin_owner
        {
            desk.state.plugin_owners.insert(pane.id.clone(), owner);
        }
    }

    fn accepts(&self, pane: &Pane, host: &str) -> bool {
        if !self.in_workspace(&pane.workspace_id)
            || self.pane.provider_id != pane.provider_id
            || self.pane.pane_type != pane.pane_type
        {
            return false;
        }
        if let Some(file) = &self.deleted_file {
            return file.same_document(&self.pane, pane, host);
        }
        if self.reservation.is_some() {
            return pane.id == self.pane.id
                && reservation::placeholder(pane)
                && pane
                    .resource_server_id
                    .as_deref()
                    .is_none_or(|id| id == host);
        }
        pane.pane_type != "chat"
            || chat::Chat::new(&self.pane, host).is_some_and(|chat| chat.matches(pane, host))
    }

    fn place(&self, layout: &mut Layout, id: &str) {
        let Some(index) = layout
            .tabs
            .iter()
            .position(|tree| matches!(tree, Tree::Leaf(key) if key == id))
        else {
            return;
        };
        let mut order: Vec<_> = layout
            .tabs
            .iter()
            .map(|tab| layout.tab_id(tab).to_owned())
            .collect();
        let restored = order.remove(index);
        let destination = order
            .iter()
            .position(|tab| tab == &self.tab)
            .map_or_else(|| self.index.min(order.len()), |i| i + 1);
        order.insert(destination, restored);
        let _ = layout.reorder(order);
    }
}

impl Desk {
    pub(super) fn remember_closed(&mut self, pane: ClosedPane) {
        pane.remember(&mut self.closed);
    }

    fn can_reopen_here(&self) -> bool {
        !self.loading
            && self.offline.is_none()
            && (!self.client.is_relayed() || self.routes.approved(&self.machine.id, &self.client))
    }

    pub(in crate::desk) fn closed_index(&self) -> Option<usize> {
        if !self.can_reopen_here() {
            return None;
        }
        latest(&self.closed, self.workspace()?, &self.machine.id)
    }

    pub(in crate::desk) fn reopen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(workspace) = self.workspace().map(|ws| ws.id.clone()) else {
            return;
        };
        while let Some(index) = self.closed_index() {
            let mut closed = self.closed.remove(index);
            if closed.prepare_reservation(self, cx).is_none() {
                continue;
            }
            match closed.target(self, cx) {
                None => continue,
                Some(Target::Select(id)) => self.select_pane(&id, window, cx),
                Some(Target::Subagent(agent)) => {
                    let Some(id) = closed.add_subagent(&mut self.state, &workspace, agent) else {
                        continue;
                    };
                    self.reconcile(window, cx);
                    self.select_pane(&id, window, cx);
                }
                Some(Target::Create) => {
                    let id = Uuid::new_v4().to_string();
                    if !closed.move_reservation(self, &id, cx) {
                        continue;
                    }
                    self.upsert(
                        workspace,
                        id,
                        closed.tab(),
                        Placement::Reopen(Box::new(closed)),
                        window,
                        cx,
                    );
                }
            }
            return;
        }
    }
}

fn mounted<'a>(
    workspace: &'a Workspace,
    layout: &'a Layout,
    nav: &'a Navigation,
) -> impl Iterator<Item = &'a Pane> {
    let mut leaves = Vec::new();
    for tab in &layout.tabs {
        tab.leaves(&mut leaves);
    }
    leaves.into_iter().filter_map(move |id| {
        nav.pane(id)
            .filter(|pane| pane.id == id && pane.workspace_id == workspace.id)
    })
}

fn latest(history: &[ClosedPane], workspace: &Workspace, machine: &str) -> Option<usize> {
    if !available(workspace, machine) {
        return None;
    }
    history
        .iter()
        .rposition(|saved| saved.in_workspace(&workspace.id))
}

fn available(workspace: &Workspace, machine: &str) -> bool {
    !workspace.is_archived && workspace.server_id == machine
}
