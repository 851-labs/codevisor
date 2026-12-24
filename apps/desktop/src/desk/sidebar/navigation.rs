use super::{Desk, Id, TabIndex, tabs};
use crate::desk::fleet::{PeerAction, PeerTarget};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
    sections::Order,
};
use gpui::{App, Context, Window};
use std::collections::HashMap;
use std::sync::Arc;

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
    project: Option<String>,
    pane: Option<Arc<PaneTarget>>,
    pub archived: bool,
}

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
    ChangeArchive,
    Pin {
        was_pinned: bool,
    },
    Move(Id, Option<Order>),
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

impl Location {
    pub fn new(connection: ConnectionId, workspace: &str) -> Self {
        Self {
            connection,
            workspace: workspace.into(),
        }
    }

    pub fn active(&self) -> Row {
        Row {
            at: self.clone(),
            project: None,
            pane: None,
            archived: false,
        }
    }
}

impl Row {
    pub fn new(connection: ConnectionId, ws: &Workspace, pane: Option<&Pane>) -> Self {
        Self {
            at: Location::new(connection, &ws.id),
            project: Some(ws.project_id.clone()),
            pane: pane.map(|p| {
                Arc::new(PaneTarget {
                    id: p.id.clone(),
                    created_at: p.created_at.clone(),
                    revision: p.revision,
                })
            }),
            archived: ws.is_archived,
        }
    }

    pub fn pane_id(&self) -> Option<&str> {
        self.pane.as_ref().map(|p| p.id.as_str())
    }

    pub fn owner<'a>(&self, source: &'a Desk, cx: &'a App) -> Option<&'a Desk> {
        let desk = source.sidebar_desk(self.at.connection, cx)?;
        self.available(desk).then_some(desk)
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
            && ws.is_archived == self.archived
            && self
                .project
                .as_ref()
                .is_none_or(|project| project == &ws.project_id)
            && !nav.project(&ws.project_id).is_some_and(|p| p.is_bot)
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
        matches!(self.action, Action::Select { .. } | Action::NewTab)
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
        if !self.row.available(desk) {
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
            Action::ChangeArchive | Action::Move(..) | Action::CreateSection(_)
                if desk.client.is_runner() => {}
            Action::ChangeArchive => {
                if desk.visible && !self.row.archived {
                    desk.will_archive(id, window, cx);
                }
                desk.set_archived(id.clone(), !self.row.archived, window, cx)
            }
            _ if self.row.archived => {}
            Action::NewTab => {
                desk.pick_workspace(id, window, cx);
                desk.new_tab(None, window, cx);
            }
            Action::Close => {
                if let Some(pane) = pane {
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
                desk.place_workspace(id.clone(), to.clone(), order.clone(), cx);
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
        match self.sidebar_step(next, cx) {
            Some(Some(row)) => row.perform(Action::Select { keep: false }, self, window, cx),
            Some(None) => self.navigate(None, window, cx),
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

    fn sidebar_step(&self, next: bool, cx: &App) -> Option<Option<Row>> {
        let indices = self.sidebar_indices(cx);
        let mut stops = vec![None];
        let mut selected = self.state.selected.is_none().then_some(0);
        let listing = self.listing(cx);
        for group in &listing.groups {
            for (ws, _) in listing.visible_rows(group, self.state.selected.as_deref()) {
                let (desk, index) = &indices[ws.server_id.as_str()];
                let connection = desk.client.connection_id();
                let mut tabs = index.tabs(ws, desk.state.layouts.get(&ws.id));
                let current = connection == self.client.connection_id()
                    && self.state.selected.as_ref() == Some(&ws.id);
                if current {
                    selected = Some(stops.len());
                }
                stops.push(Some(Row::new(connection, ws, tabs.main)));
                tabs.apply_visibility(ws.is_archived, group.closed, current);
                for tab in tabs.side {
                    if current && tab.selected {
                        selected = Some(stops.len());
                    }
                    stops.push(Some(Row::new(connection, ws, Some(tab.pane))));
                }
            }
        }
        let destination = tabs::step(stops.len(), selected, next)?;
        Some(stops.swap_remove(destination))
    }
}
