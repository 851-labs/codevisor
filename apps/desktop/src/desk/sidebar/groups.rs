use super::tree::Tree;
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

impl<'a> Listing<'a> {
    pub fn new(
        nav: &'a Navigation,
        state: &ServerState,
        sections: &Sections,
        machine: &Machine,
        limit: usize,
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
            } else if state.grouping == Grouping::Flat {
                list.roots.push(ws);
            } else if !list.closed {
                let key = if state.grouping == Grouping::Machine {
                    &ws.server_id
                } else {
                    &ws.project_id
                };
                let i = *index.entry(key.as_str()).or_insert_with(|| {
                    let (id, title) = if state.grouping == Grouping::Machine {
                        (
                            Id::Machine(key.to_string()),
                            if *key == machine.id {
                                machine.name.as_str()
                            } else {
                                key.as_str()
                            },
                        )
                    } else {
                        let title = nav
                            .project(key)
                            .map_or("Unknown Project", |p| p.name.as_str());
                        (Id::Project(key.to_string()), title)
                    };
                    nested.push(Group::new(id, title, state));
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
        if !tree.archived.is_empty() {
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
