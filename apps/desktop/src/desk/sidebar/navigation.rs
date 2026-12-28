use super::{
    Desk, Id, Listing, TabIndex,
    groups::{Entry, pending_workspace},
    sections::Placement,
    tabs::{self, WorkspaceTabs},
    tree,
};
use crate::desk::fleet::{PeerAction, PeerTarget};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
    sections::{Changes, Order},
};
use desktop_inspector::AgentWorkspace;
use gpui::{App, Context, Window};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Location {
    pub connection: ConnectionId,
    pub workspace: String,
}

#[derive(Clone)]
pub(super) struct Row {
    pub at: Location,
    agent: Option<Rc<AgentWorkspace>>,
    workspace: Arc<WorkspaceTarget>,
    pane: Option<Arc<PaneTarget>>,
}

#[derive(PartialEq, Eq)]
struct WorkspaceTarget {
    server: String,
    project: String,
    created_at: String,
    archive: Option<ArchiveTarget>,
}

#[derive(PartialEq, Eq)]
struct ArchiveTarget {
    main: Option<String>,
    archived_at: Option<String>,
}

#[derive(PartialEq, Eq)]
struct PaneTarget {
    id: String,
    created_at: String,
    revision: u64,
}

#[derive(Clone)]
pub(super) enum Action {
    Select {
        keep: bool,
    },
    NewTab,
    Close,
    Keep,
    Restore,
    Pin {
        was_pinned: bool,
    },
    Move(Id, Option<Order>),
    ReorderSibling {
        origin: ConnectionId,
        parent: Row,
        anchor: Row,
        after: bool,
    },
    Assign(Option<Uuid>),
    CreateSection(String),
    ReorderTab {
        source: String,
        anchor: String,
        after: bool,
    },
}

#[derive(Clone)]
pub(crate) struct Request {
    row: Row,
    action: Action,
}

enum Stop {
    NewChat,
    Pending { owner: ConnectionId, id: Uuid },
    Workspace(Row),
}

impl Location {
    pub fn new(connection: ConnectionId, workspace: &str) -> Self {
        Self {
            connection,
            workspace: workspace.into(),
        }
    }
}

impl Row {
    pub fn new(connection: ConnectionId, ws: &Workspace, pane: Option<&Pane>) -> Self {
        Self {
            at: Location::new(connection, &ws.id),
            agent: None,
            workspace: Arc::new(WorkspaceTarget {
                server: ws.server_id.clone(),
                project: ws.project_id.clone(),
                created_at: ws.created_at.clone(),
                archive: ws.is_archived.then(|| ArchiveTarget {
                    main: ws.main_session_id.clone(),
                    archived_at: ws.archived_at.clone(),
                }),
            }),
            pane: pane.map(|p| {
                Arc::new(PaneTarget {
                    id: p.id.clone(),
                    created_at: p.created_at.clone(),
                    revision: p.revision,
                })
            }),
        }
    }

    pub fn agent(target: AgentWorkspace, owner: &Desk) -> Option<Self> {
        let ws = target.workspace(&owner.machine.id, &owner.nav)?;
        let mut row = Self::new(target.connection(), ws, None);
        row.agent = Some(Rc::new(target));
        Some(row)
    }

    pub(super) fn same_target(&self, other: &Self) -> bool {
        self.at == other.at
            && self.workspace == other.workspace
            && self.pane == other.pane
            && self.agent.as_ref().map(|a| a.host()) == other.agent.as_ref().map(|a| a.host())
    }

    pub fn archived(&self) -> bool {
        self.workspace.archive.is_some()
    }

    pub fn is_agent(&self) -> bool {
        self.agent.is_some()
    }

    pub fn pane_id(&self) -> Option<&str> {
        self.pane.as_ref().map(|p| p.id.as_str())
    }

    pub(super) fn workspace_key(&self) -> Option<tree::Key<'_>> {
        if self.is_agent() || self.pane.is_some() || self.archived() {
            return None;
        }
        Some((&self.workspace.server, &self.at.workspace))
    }

    pub fn owner<'a>(&self, source: &'a Desk, cx: &'a App) -> Option<&'a Desk> {
        let desk = source.sidebar_desk(self.at.connection, cx)?;
        if !self.available(desk)
            || self
                .agent
                .as_ref()
                .is_some_and(|agent| !source.owns_agent_list(agent.host()) || !agent.current(cx))
        {
            return None;
        }
        let key = (desk.machine.id.as_str(), self.at.workspace.as_str());
        let replaced = source
            .pending_rows(cx)
            .iter()
            .any(|row| pending_workspace(row) == Some(key));
        (!replaced).then_some(desk)
    }

    fn available(&self, owner: &Desk) -> bool {
        owner.client.connection_id() == self.at.connection
            && !owner.loading
            && self.matches(&owner.machine.id, &owner.nav)
    }

    fn matches(&self, machine: &str, nav: &Navigation) -> bool {
        let Some(ws) = nav.workspace(&self.at.workspace) else {
            return false;
        };
        ws.id == self.at.workspace
            && ws.server_id == machine
            && self.workspace.server == ws.server_id
            && self.workspace.project == ws.project_id
            && self.workspace.created_at == ws.created_at
            && self.agent.as_ref().is_none_or(|agent| {
                agent.connection() == self.at.connection
                    && agent
                        .workspace(machine, nav)
                        .is_some_and(|target| target.id == ws.id)
            })
            && ws.is_archived == self.archived()
            && self.workspace.archive.as_ref().is_none_or(|archive| {
                archive.main == ws.main_session_id && archive.archived_at == ws.archived_at
            })
            && !nav
                .project(&ws.project_id)
                .is_some_and(|p| crate::desk::bots::in_bot_sidebar(ws, p))
            && self.pane.as_ref().is_none_or(|target| {
                nav.pane(&target.id).is_some_and(|p| {
                    p.id == target.id
                        && p.workspace_id == ws.id
                        && p.created_at == target.created_at
                        && p.revision == target.revision
                })
            })
    }

    pub fn perform(
        &self,
        action: Action,
        source: &mut Desk,
        window: &mut Window,
        cx: &mut Context<Desk>,
    ) {
        if !source.visible || source.modal_open() || self.owner(source, cx).is_none() {
            return;
        }
        let request = Request {
            row: self.clone(),
            action,
        };
        if self.at.connection == source.client.connection_id() {
            request.run(source, window, cx);
        } else {
            source.send_to_peer(
                PeerTarget {
                    connection: self.at.connection,
                    action: PeerAction::Sidebar(Box::new(request)),
                },
                cx,
            );
        }
    }
}

impl Request {
    pub(crate) fn activates(&self) -> bool {
        match self.action {
            Action::Select { .. } | Action::NewTab => true,
            Action::Close => self.row.pane.is_some() && !self.row.archived(),
            _ => false,
        }
    }

    pub(crate) fn available(&self, owner: &Desk) -> bool {
        self.row.available(owner)
            && owner.offline.is_none()
            && (!self.activates() || !owner.modal_open())
    }

    pub(in crate::desk) fn run(
        &self,
        desk: &mut Desk,
        window: &mut Window,
        cx: &mut Context<Desk>,
    ) {
        if !self.row.available(desk) || self.row.agent.as_ref().is_some_and(|a| !a.current(cx)) {
            return;
        }
        let id = &self.row.at.workspace;
        let pane = self.row.pane_id();
        match &self.action {
            Action::Select { keep } => {
                if let Some(pane) = pane {
                    if *keep {
                        desk.keep_document(id, pane, cx);
                    }
                    desk.select_pane(pane, window, cx);
                } else {
                    desk.pick_workspace(id, window, cx);
                }
            }
            _ if desk.offline.is_some() => {}
            Action::Restore
            | Action::Move(..)
            | Action::ReorderSibling { .. }
            | Action::Assign(_)
            | Action::CreateSection(_)
                if desk.client.is_runner() => {}
            Action::Restore => {
                if self.row.archived() {
                    desk.change_archive(id.clone(), false, window, cx)
                }
            }
            _ if self.row.archived() => {}
            Action::NewTab => {
                desk.pick_workspace(id, window, cx);
                desk.new_tab(None, window, cx);
            }
            Action::Close => {
                let Some(pane) = pane else { return };
                if !desk.visible
                    || desk.modal_open()
                    || desk.checking_close
                    || crate::confirm::active(cx)
                {
                    return;
                }
                if desk.state.selected.as_ref() != Some(id) {
                    desk.pick_workspace(id, window, cx);
                }
                if desk.state.selected.as_ref() == Some(id) && self.row.available(desk) {
                    desk.close_tab(pane, window, cx);
                }
            }
            Action::Keep => {
                if let Some(pane) = pane {
                    desk.keep_document(id, pane, cx);
                }
            }
            Action::Pin { was_pinned } => {
                if desk.state.pinned.contains(id) == *was_pinned
                    && desk.listing(cx).tree.can_pin(&desk.machine.id, id)
                {
                    desk.pin(id.clone(), cx);
                }
            }
            Action::Move(to, order) => {
                desk.place_workspace(id.clone(), Placement::Drop(to.clone()), order.clone(), cx);
            }
            Action::ReorderSibling {
                origin,
                parent,
                anchor,
                after,
            } => match desk.sibling_order(*origin, &self.row, parent, anchor, *after, cx) {
                Ok(Some(order)) => {
                    desk.commit_sections(Ok(Changes::default()), Some(order), None, cx)
                }
                Ok(None) => {}
                Err(error) => {
                    desk.notice = Some(error.to_string());
                    cx.notify();
                }
            },
            Action::Assign(_) | Action::CreateSection(_)
                if !desk.listing(cx).tree.is_root(&desk.machine.id, id) => {}
            Action::Assign(section) => {
                desk.place_workspace(id.clone(), Placement::Assign(*section), None, cx);
            }
            Action::CreateSection(name) => desk.create_section(name, Some(id.clone()), cx),
            Action::ReorderTab {
                source,
                anchor,
                after,
            } => desk.reorder_tab(id, source, anchor, *after, cx),
        }
    }
}

impl Desk {
    pub(in crate::desk) fn step_sidebar(
        &mut self,
        next: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let destination = {
            let listing = self.listing(cx);
            let indices = self.sidebar_indices(cx);
            step(&listing, next, |ws| {
                let (desk, index) = &indices[ws.server_id.as_str()];
                (
                    desk.client.connection_id(),
                    index.tabs(ws, desk.state.layouts.get(&ws.id)),
                )
            })
        };
        match destination {
            Some(Stop::Workspace(row)) => {
                row.perform(Action::Select { keep: false }, self, window, cx)
            }
            Some(Stop::Pending { owner, id }) => self.open_pending(owner, id, window, cx),
            Some(Stop::NewChat) => self.navigate(None, window, cx),
            None => {}
        }
    }

    pub(super) fn sidebar_indices<'a>(
        &'a self,
        cx: &'a App,
    ) -> HashMap<&'a str, (&'a Desk, TabIndex<'a>)> {
        self.sidebar_desks(cx)
            .map(|desk| (desk.machine.id.as_str(), (desk, TabIndex::new(&desk.nav))))
            .collect()
    }
}

fn step<'a>(
    listing: &Listing<'a>,
    next: bool,
    workspace_tabs: impl Fn(&Workspace) -> (ConnectionId, WorkspaceTabs<'a>),
) -> Option<Stop> {
    let mut stops = vec![Stop::NewChat];
    let mut selected = listing.new_chat_selected.then_some(0);
    for group in &listing.groups {
        for row in listing.visible_rows(group) {
            if row.selected {
                selected = Some(stops.len());
            }
            let ws = match row.entry {
                Entry::CloudArchive(_) | Entry::Saved(_) => continue,
                Entry::Pending(pending) => {
                    stops.push(Stop::Pending {
                        owner: pending.owner,
                        id: pending.id,
                    });
                    continue;
                }
                Entry::Workspace(ws) => ws,
            };
            let (connection, mut tabs) = workspace_tabs(ws);
            stops.push(Stop::Workspace(Row::new(connection, ws, tabs.main)));
            tabs.apply_visibility(group.closed, row.selected);
            for tab in tabs.side {
                if row.selected && tab.selected {
                    selected = Some(stops.len());
                }
                stops.push(Stop::Workspace(Row::new(connection, ws, Some(tab.pane))));
            }
        }
    }
    let destination = tabs::step(stops.len(), selected, next)?;
    Some(stops.swap_remove(destination))
}
