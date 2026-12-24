use super::{Desk, tree::Tree};
use crate::profile::{Grouping, RowDetail, ServerState};
use anyhow::{Context, Result};
use desktop_core::{
    navigation::{Machine, Navigation, Session, Workspace},
    sections::{Order, Sections, position},
};
use std::collections::HashMap;
use uuid::Uuid;

pub(super) const PAGE: usize = 10;

#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub(super) enum Id {
    Pinned,
    Custom(Uuid),
    List,
    Project(String),
    Machine(String),
    Archive,
}

impl Id {
    pub fn key(&self) -> String {
        match self {
            Self::Pinned => "Pinned".into(),
            Self::Custom(id) => format!("section:{id}"),
            Self::List => "Workspaces".into(),
            Self::Project(id) => format!("project:{id}"),
            Self::Machine(id) => format!("machine:{id}"),
            Self::Archive => "Archived".into(),
        }
    }
    pub fn nested(&self) -> bool {
        matches!(self, Self::Project(_) | Self::Machine(_))
    }
    pub fn section(&self) -> Option<Uuid> {
        match self {
            Self::Custom(id) => Some(*id),
            _ => None,
        }
    }
}

pub(super) struct Group<'a> {
    pub id: Id,
    pub title: String,
    pub roots: Vec<&'a Workspace>,
    pub closed: bool,
    pub more: bool,
}

impl<'a> Group<'a> {
    fn new(id: Id, title: impl Into<String>, state: &ServerState) -> Self {
        let closed = state.collapsed.contains(&id.key());
        Self {
            id,
            title: title.into(),
            roots: Vec::new(),
            closed,
            more: false,
        }
    }
}

pub(super) struct Listing<'a> {
    pub tree: Tree<'a>,
    pub groups: Vec<Group<'a>>,
}

impl Desk {
    pub(in crate::desk) fn palette_workspaces(&self) -> Vec<&Workspace> {
        Listing::build(
            &self.nav,
            &self.state,
            &self.sections.data,
            &self.machine,
            None,
        )
        .destinations()
    }

    pub(in crate::desk) fn active_workspace_sections(&self) -> Vec<Vec<&str>> {
        self.listing()
            .active_sections(self.state.selected.as_deref())
    }
}

impl<'a> Listing<'a> {
    pub fn new(
        nav: &'a Navigation,
        state: &ServerState,
        sections: &Sections,
        machine: &Machine,
        limit: usize,
    ) -> Self {
        Self::build(nav, state, sections, machine, Some(limit))
    }

    fn build(
        nav: &'a Navigation,
        state: &ServerState,
        sections: &Sections,
        machine: &Machine,
        archive_limit: Option<usize>,
    ) -> Self {
        let tree = Tree::new(nav, state);
        let mut pinned = Group::new(Id::Pinned, "Pinned", state);
        let list_title = match state.grouping {
            Grouping::Flat => "Workspaces",
            Grouping::Project => "Projects",
            Grouping::Machine => "Machines",
        };
        let mut list = Group::new(Id::List, list_title, state);
        let mut groups = Vec::new();
        let mut custom: Vec<_> = sections
            .items
            .iter()
            .map(|s| Group::new(Id::Custom(s.id), s.name.clone(), state))
            .collect();
        let by_id: HashMap<_, _> = sections
            .items
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id, i))
            .collect();
        let mut nested: Vec<Group<'a>> = Vec::new();
        let mut index = HashMap::new();
        for &ws in &tree.roots {
            if tree.can_pin(&ws.id) && state.pinned.contains(&ws.id) {
                pinned.roots.push(ws);
            } else if let Some(i) = sections.membership(&ws.id).and_then(|id| by_id.get(&id)) {
                custom[*i].roots.push(ws);
            } else if state.grouping == Grouping::Flat || (list.closed && archive_limit.is_some()) {
                list.roots.push(ws);
            } else {
                let project = nav.project(&ws.project_id);
                let key = if state.grouping == Grouping::Machine {
                    Id::Machine(ws.server_id.clone())
                } else {
                    let repository = project
                        .and_then(|p| p.repo_key.as_deref())
                        .filter(|repo| !repo.trim().is_empty());
                    Id::Project(
                        repository
                            .map_or_else(|| ws.project_id.clone(), |repo| format!("repo|{repo}")),
                    )
                };
                let i = *index.entry(key.clone()).or_insert_with(|| {
                    let title = if state.grouping == Grouping::Machine {
                        if ws.server_id == machine.id {
                            machine.name.as_str()
                        } else {
                            ws.server_id.as_str()
                        }
                    } else {
                        project.map_or("Unknown Project", |p| p.name.as_str())
                    };
                    nested.push(Group::new(key, title, state));
                    nested.len() - 1
                });
                nested[i].roots.push(ws);
            }
        }
        if !pinned.roots.is_empty() {
            groups.push(pinned);
        }
        groups.extend(custom);
        if !list.roots.is_empty() || !nested.is_empty() || list.closed || !sections.items.is_empty()
        {
            groups.push(list);
        }
        if !state.group_order.is_empty() {
            let rank: HashMap<_, _> = state
                .group_order
                .iter()
                .enumerate()
                .map(|(i, g)| (g, i))
                .collect();
            nested.sort_by_cached_key(|g| rank.get(&g.id.key()).copied().unwrap_or(usize::MAX));
        }
        groups.extend(nested);
        if let Some(limit) = archive_limit.filter(|_| !tree.archived.is_empty()) {
            let mut archive = Group::new(Id::Archive, "Archived", state);
            let selected = state
                .selected
                .as_ref()
                .and_then(|id| tree.archived.iter().position(|w| &w.id == id));
            let count = limit.max(selected.map_or(0, |i| i + 1));
            archive.roots.extend(tree.archived.iter().take(count));
            archive.more = tree.archived.len() > count;
            groups.push(archive);
        }
        Self { tree, groups }
    }

    fn destinations(&self) -> Vec<&'a Workspace> {
        let mut seen = std::collections::HashSet::new();
        self.groups
            .iter()
            .filter(|g| g.id != Id::Archive)
            .flat_map(|g| self.tree.rows(&g.roots))
            .filter_map(|(ws, _)| seen.insert(ws.id.to_ascii_lowercase()).then_some(ws))
            .collect()
    }

    pub(super) fn visible_rows(
        &self,
        group: &Group<'a>,
        selected: Option<&str>,
    ) -> Vec<(&'a Workspace, usize)> {
        if !group.closed {
            return self.tree.rows(&group.roots);
        }
        let Some(selected) = selected else {
            return Vec::new();
        };
        self.tree
            .rows(&group.roots)
            .into_iter()
            .filter(|(ws, _)| ws.id == selected)
            .map(|(ws, _)| (ws, 0))
            .collect()
    }

    fn active_sections(&self, selected: Option<&str>) -> Vec<Vec<&'a str>> {
        self.groups
            .iter()
            .filter(|group| group.id != Id::Archive)
            .map(|group| {
                self.visible_rows(group, selected)
                    .into_iter()
                    .map(|(ws, _)| ws.id.as_str())
                    .collect::<Vec<_>>()
            })
            .filter(|rows| !rows.is_empty())
            .collect()
    }
}

pub(super) fn order(
    moving: &Workspace,
    group: &Group<'_>,
    anchor: &str,
    after: bool,
) -> Result<Option<Order>> {
    let others: Vec<_> = group
        .roots
        .iter()
        .copied()
        .filter(|w| w.id != moving.id)
        .collect();
    let i = others
        .iter()
        .position(|w| w.id == anchor)
        .context("The destination has moved")?
        + usize::from(after);
    if group.roots.get(i).is_some_and(|w| w.id == moving.id) {
        return Ok(None);
    }
    let lower = i
        .checked_sub(1)
        .and_then(|p| others[p].sidebar_position.as_deref());
    let upper = others.get(i).and_then(|w| w.sidebar_position.as_deref());
    let position = position::between(lower, upper, &moving.id)
        .context("The workspace order changed. Try moving it again.")?;
    Ok(Some(Order {
        workspace: moving.id.clone(),
        position,
        revision: moving.sidebar_order_revision.unwrap_or(1).max(1),
    }))
}

pub(super) fn subtitle(
    state: &ServerState,
    ws: &Workspace,
    session: Option<&Session>,
    project: &str,
    names_project: bool,
) -> String {
    let mut parts = Vec::new();
    for detail in &state.row_details {
        let value = match detail {
            RowDetail::Project if !names_project => project,
            RowDetail::Branch => ws
                .git
                .as_ref()
                .and_then(|g| g.branch.as_deref())
                .unwrap_or(""),
            RowDetail::Handle if ws.handle != ws.name => &ws.handle,
            RowDetail::Status => match session.map(|s| s.sidebar_state.as_str()) {
                Some("waitingForUser") => "Waiting for you",
                Some("errored") => "Error",
                Some("inProgress") => "Working",
                _ => "",
            },
            _ => "",
        };
        if !value.is_empty() && !parts.contains(&value) {
            parts.push(value);
        }
    }
    parts.join(" · ")
}

#[cfg(test)]
mod tests;
