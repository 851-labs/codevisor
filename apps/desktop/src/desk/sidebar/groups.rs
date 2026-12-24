use super::{
    Desk,
    tree::{self, Tree},
};
use crate::profile::{Grouping, RowDetail, ServerState};
use anyhow::{Context, Result};
use desktop_core::{
    navigation::{Machine, Navigation, Session, Workspace},
    sections::{Order, Sections, position},
};
use gpui::App;
use std::collections::{HashMap, HashSet};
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
    pub(super) fn order_key(&self) -> String {
        match self {
            Self::Project(id) => format!("project:{}", super::order::project_id(id)),
            _ => self.key(),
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
    pub selected_server: &'a str,
    pub tree: Tree<'a>,
    pub groups: Vec<Group<'a>>,
}

pub(super) struct Source<'a> {
    pub machine: &'a Machine,
    pub state: &'a ServerState,
    pub nav: &'a Navigation,
    pub sections: &'a Sections,
}

pub(super) fn repo(project: &desktop_core::navigation::Project) -> Option<&str> {
    project
        .repo_key
        .as_deref()
        .filter(|key| !project.is_bot && !project.is_scratch && !key.trim().is_empty())
}

fn ambiguous_members<'a>(navs: impl IntoIterator<Item = &'a Navigation>) -> HashSet<String> {
    let mut known = HashSet::new();
    let mut duplicates = HashSet::new();
    for nav in navs {
        for ws in &nav.workspaces {
            if !known.insert(ws.id.to_ascii_lowercase()) {
                duplicates.insert(ws.id.to_ascii_lowercase());
            }
        }
    }
    duplicates
}

impl Desk {
    pub(in crate::desk) fn palette_workspaces<'a>(&'a self, cx: &'a App) -> Vec<&'a Workspace> {
        self.workspace_listing(None, cx).destinations()
    }

    pub(super) fn workspace_listing<'a>(
        &'a self,
        limit: Option<usize>,
        cx: &'a App,
    ) -> Listing<'a> {
        let sources = self.sidebar_sources(cx);
        let state = &self.sidebar_host(cx).state;
        Listing::fleet(&sources, state, limit)
    }
}

impl<'a> Listing<'a> {
    #[cfg(test)]
    fn new(
        nav: &'a Navigation,
        state: &'a ServerState,
        sections: &'a Sections,
        machine: &'a Machine,
        limit: usize,
    ) -> Self {
        Self::build(nav, state, sections, machine, Some(limit))
    }

    #[cfg(test)]
    fn build(
        nav: &'a Navigation,
        state: &'a ServerState,
        sections: &'a Sections,
        machine: &'a Machine,
        archive_limit: Option<usize>,
    ) -> Self {
        Self::fleet(
            &[Source {
                nav,
                state,
                sections,
                machine,
            }],
            state,
            archive_limit,
        )
    }

    fn fleet(sources: &[Source<'a>], state: &ServerState, archive_limit: Option<usize>) -> Self {
        let active = &sources[0];
        let selected_server = active.machine.id.as_str();
        let selected = active
            .state
            .selected
            .as_deref()
            .map(|id| (selected_server, id));
        let mut machines = HashMap::new();
        let mut projects = HashMap::new();
        let mut primary = HashMap::new();
        let mut rows = Vec::new();
        for source in sources {
            let server = source.machine.id.as_str();
            machines.insert(server, source);
            for project in &source.nav.projects {
                projects.insert((server, project.id.as_str()), project);
                if let Some(key) = repo(project) {
                    let candidate = (
                        (&project.created_at, server, &project.id),
                        project.name.as_str(),
                    );
                    let current = primary.entry(key).or_insert(candidate);
                    if candidate.0 < current.0 {
                        *current = candidate;
                    }
                }
            }
            rows.push((server, source.nav, source.state));
        }
        let tree = Tree::build(&rows, selected);
        let grouping = state.effective_grouping(sources.len());
        let merged;
        let sections = if sources.len() > 1 {
            merged = Sections::merged(sources.iter().map(|source| source.sections));
            &merged
        } else {
            active.sections
        };
        let ambiguous = if !sections.items.is_empty() && sources.len() > 1 {
            ambiguous_members(sources.iter().map(|s| s.nav))
        } else {
            HashSet::new()
        };
        let mut pinned = Group::new(Id::Pinned, "Pinned", state);
        let list_title = match grouping {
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
            let source = machines[ws.server_id.as_str()];
            let machine = source.machine;
            if tree.can_pin(&ws.server_id, &ws.id) && source.state.pinned.contains(&ws.id) {
                pinned.roots.push(ws);
            } else if let Some(i) = sections.membership(&ws.id).and_then(|id| by_id.get(&id))
                && !ambiguous.contains(&ws.id.to_ascii_lowercase())
            {
                custom[*i].roots.push(ws);
            } else if grouping == Grouping::Flat || (list.closed && archive_limit.is_some()) {
                list.roots.push(ws);
            } else {
                let project = projects
                    .get(&(ws.server_id.as_str(), ws.project_id.as_str()))
                    .copied();
                let key = if grouping == Grouping::Machine {
                    Id::Machine(ws.server_id.clone())
                } else {
                    let repository = project.and_then(repo);
                    Id::Project(repository.map_or_else(
                        || format!("project|{}|{}", ws.server_id, ws.project_id),
                        |repo| format!("repo|{repo}"),
                    ))
                };
                let i = *index.entry(key.clone()).or_insert_with(|| {
                    let title = if grouping == Grouping::Machine {
                        machine.name.as_str()
                    } else {
                        project.map_or("Unknown Project", |p| {
                            repo(p)
                                .and_then(|key| primary.get(key))
                                .map_or(p.name.as_str(), |(_, title)| *title)
                        })
                    };
                    let mut group = Group::new(key, title, state);
                    if sources.len() == 1 && state.collapsed.contains(&group.id.order_key()) {
                        group.closed = true;
                    }
                    nested.push(group);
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
            nested.sort_by_cached_key(|g| {
                rank.get(&g.id.key())
                    .or_else(|| rank.get(&g.id.order_key()))
                    .copied()
                    .unwrap_or(usize::MAX)
            });
        }
        groups.extend(nested);
        if let Some(limit) = archive_limit.filter(|_| !tree.archived.is_empty()) {
            let mut archive = Group::new(Id::Archive, "Archived", state);
            let selected =
                selected.and_then(|id| tree.archived.iter().position(|w| tree::key(w) == id));
            let count = limit.max(selected.map_or(0, |i| i + 1));
            archive.roots.extend(tree.archived.iter().take(count));
            archive.more = tree.archived.len() > count;
            groups.push(archive);
        }
        Self {
            tree,
            groups,
            selected_server,
        }
    }

    fn destinations(&self) -> Vec<&'a Workspace> {
        let mut seen = HashSet::new();
        self.groups
            .iter()
            .filter(|g| g.id != Id::Archive)
            .flat_map(|g| self.tree.rows(&g.roots))
            .filter_map(|(ws, _)| {
                seen.insert((ws.server_id.as_str(), ws.id.to_ascii_lowercase()))
                    .then_some(ws)
            })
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
            .filter(|(ws, _)| ws.server_id == self.selected_server && ws.id == selected)
            .map(|(ws, _)| (ws, 0))
            .collect()
    }

    fn sections(&self, selected: Option<&str>) -> Vec<Vec<&'a Workspace>> {
        self.groups
            .iter()
            .filter(|group| group.id != Id::Archive)
            .map(|group| {
                self.visible_rows(group, selected)
                    .into_iter()
                    .map(|(ws, _)| ws)
                    .collect::<Vec<_>>()
            })
            .filter(|rows| !rows.is_empty())
            .collect()
    }
}

impl Desk {
    pub(in crate::desk) fn active_workspace_sections<'a>(
        &'a self,
        cx: &'a App,
    ) -> Vec<Vec<crate::desk::archive_selection::Candidate<'a>>> {
        let desks: HashMap<_, _> = self
            .sidebar_desks(cx)
            .map(|desk| (desk.machine.id.as_str(), desk.client.connection_id()))
            .collect();
        self.listing(cx)
            .sections(self.state.selected.as_deref())
            .into_iter()
            .map(|group| {
                group
                    .into_iter()
                    .map(|ws| {
                        let connection = desks[ws.server_id.as_str()];
                        (
                            (connection != self.client.connection_id()).then_some(connection),
                            ws.id.as_str(),
                        )
                    })
                    .collect()
            })
            .collect()
    }
}

pub(super) fn order(
    moving: &Workspace,
    group: &Group<'_>,
    anchor: tree::Key<'_>,
    after: bool,
) -> Result<Option<Order>> {
    let others: Vec<_> = group
        .roots
        .iter()
        .copied()
        .filter(|w| tree::key(w) != tree::key(moving))
        .collect();
    let i = others
        .iter()
        .position(|w| tree::key(w) == anchor)
        .context("The destination has moved")?
        + usize::from(after);
    if group
        .roots
        .get(i)
        .is_some_and(|w| tree::key(w) == tree::key(moving))
    {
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
