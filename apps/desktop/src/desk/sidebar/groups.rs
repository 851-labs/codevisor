mod placement;

use super::{
    Desk,
    tree::{self, Tree},
};
use crate::{
    desk::pending::PendingRow,
    profile::{RowDetail, ServerState},
};
use anyhow::{Context, Result};
use desktop_core::{
    navigation::{Machine, Navigation, Session, Workspace},
    sections::{Order, Sections, position},
};
use desktop_machines::SandboxGroup;
use gpui::App;
use placement::MainGroups;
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
    SandboxProfile(String),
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
            Self::SandboxProfile(id) => format!("sandbox-profile:{id}"),
            Self::Archive => "Archived".into(),
        }
    }

    pub(super) fn order_key(&self) -> String {
        match self {
            Self::Project(id) => format!("project:{}", super::order::project_id(id)),
            _ => self.key(),
        }
    }

    pub(super) fn previous_order_key(&self) -> String {
        match self {
            Self::SandboxProfile(_) => format!("machine:{}", self.key()),
            _ => self.order_key(),
        }
    }

    pub fn nested(&self) -> bool {
        matches!(self, Self::Project(_)) || self.machine_group()
    }

    pub(super) fn machine_group(&self) -> bool {
        matches!(self, Self::Machine(_) | Self::SandboxProfile(_))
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
    pub sandbox: Option<&'a SandboxGroup>,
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
            sandbox: None,
            roots: Vec::new(),
            closed,
            more: false,
        }
    }
}

pub(super) struct Listing<'a> {
    pub tree: Tree<'a>,
    pub groups: Vec<Group<'a>>,
    pub new_chat_selected: bool,
    selected: Option<tree::Key<'a>>,
    pending: HashMap<Id, Vec<PendingRow>>,
    replacements: HashMap<tree::Key<'a>, PendingRow>,
}

pub(super) enum Entry<'a, 'p> {
    Workspace(&'a Workspace),
    Pending(&'p PendingRow),
}

pub(super) struct VisibleRow<'a, 'p> {
    pub entry: Entry<'a, 'p>,
    pub depth: usize,
    pub selected: bool,
}

pub(super) struct Source<'a> {
    pub machine: &'a Machine,
    pub sandbox: Option<&'a SandboxGroup>,
    pub state: &'a ServerState,
    pub nav: &'a Navigation,
    pub sections: &'a Sections,
}

pub(super) fn pending_workspace(row: &PendingRow) -> Option<tree::Key<'_>> {
    Some((&row.server, row.workspace.as_deref()?))
}

fn replacement_targets<'a>(
    tree: &Tree<'a>,
    pending: &[PendingRow],
) -> HashMap<tree::Key<'a>, &'a Workspace> {
    let keys: HashSet<_> = pending.iter().filter_map(pending_workspace).collect();
    if keys.is_empty() {
        return HashMap::new();
    }
    tree.rows(&tree.roots)
        .into_iter()
        .filter_map(|(ws, _)| {
            let key = tree::key(ws);
            keys.contains(&key).then_some((key, ws))
        })
        .collect()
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
        let pending = if limit.is_some() {
            self.pending_rows(cx)
        } else {
            Vec::new()
        };
        Listing::fleet(&sources, state, limit, pending)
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
        Self::build(nav, state, sections, machine, Some(limit), Vec::new())
    }

    #[cfg(test)]
    pub(super) fn build(
        nav: &'a Navigation,
        state: &'a ServerState,
        sections: &'a Sections,
        machine: &'a Machine,
        archive_limit: Option<usize>,
        pending: Vec<PendingRow>,
    ) -> Self {
        Self::fleet(
            &[Source {
                nav,
                state,
                sections,
                machine,
                sandbox: None,
            }],
            state,
            archive_limit,
            pending,
        )
    }

    fn fleet(
        sources: &[Source<'a>],
        state: &'a ServerState,
        archive_limit: Option<usize>,
        pending: Vec<PendingRow>,
    ) -> Self {
        let active = &sources[0];
        let pending_selection = pending.iter().find(|row| row.selected);
        let new_chat_selected = pending_selection.is_none() && active.state.selected.is_none();
        let selected = active
            .state
            .selected
            .as_deref()
            .filter(|_| pending_selection.is_none())
            .map(|id| (active.machine.id.as_str(), id));
        let revealed = selected.or_else(|| pending_selection.and_then(pending_workspace));
        let mut machines = HashMap::new();
        let mut rows = Vec::new();
        for source in sources {
            let server = source.machine.id.as_str();
            machines.insert(server, source);
            rows.push((server, source.nav, source.state));
        }
        let tree = Tree::build(&rows, revealed);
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
        let mut main = MainGroups::new(sources, state, archive_limit.is_none());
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
        let mut by_group = HashMap::<Id, Vec<PendingRow>>::new();
        let mut replacements = HashMap::new();
        let targets = replacement_targets(&tree, &pending);
        for row in pending {
            let Some(source) = machines.get(row.server.as_str()) else {
                continue;
            };
            if let Some(&ws) = pending_workspace(&row).and_then(|key| targets.get(&key)) {
                let key = tree::key(ws);
                if row.selected || !replacements.contains_key(&key) {
                    replacements.insert(key, row);
                }
                continue;
            }
            let group = main.pending_group(source, &row);
            by_group.entry(group).or_default().push(row);
        }
        for &ws in &tree.roots {
            let source = machines[ws.server_id.as_str()];
            if tree.can_pin(&ws.server_id, &ws.id) && source.state.pinned.contains(&ws.id) {
                pinned.roots.push(ws);
            } else if let Some(i) = sections.membership(&ws.id).and_then(|id| by_id.get(&id))
                && !ambiguous.contains(&ws.id.to_ascii_lowercase())
            {
                custom[*i].roots.push(ws);
            } else {
                main.group(source, Some(&ws.project_id), None)
                    .roots
                    .push(ws);
            }
        }
        if !pinned.roots.is_empty() {
            groups.push(pinned);
        }
        groups.extend(custom);
        main.append(
            &mut groups,
            !sections.items.is_empty() || by_group.contains_key(&Id::List),
        );
        if let Some(limit) = archive_limit.filter(|_| !tree.archived.is_empty()) {
            let mut archive = Group::new(Id::Archive, "Archived", state);
            let archive_selection =
                selected.and_then(|id| tree.archived.iter().position(|w| tree::key(w) == id));
            let count = limit.max(archive_selection.map_or(0, |i| i + 1));
            archive.roots.extend(tree.archived.iter().take(count));
            archive.more = tree.archived.len() > count;
            groups.push(archive);
        }
        Self {
            tree,
            groups,
            new_chat_selected,
            selected,
            pending: by_group,
            replacements,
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

    pub(super) fn visible_rows<'p>(
        &'p self,
        group: &Group<'a>,
    ) -> impl Iterator<Item = VisibleRow<'a, 'p>> {
        let pending = self
            .pending
            .get(&group.id)
            .into_iter()
            .flatten()
            .map(|row| (Entry::Pending(row), 0));
        let roots = if group.closed && self.new_chat_selected {
            &[][..]
        } else {
            group.roots.as_slice()
        };
        let workspaces = self.tree.rows(roots).into_iter().map(|(ws, depth)| {
            let entry = self
                .replacements
                .get(&tree::key(ws))
                .map_or(Entry::Workspace(ws), Entry::Pending);
            (entry, depth)
        });
        pending.chain(workspaces).filter_map(move |(entry, depth)| {
            let selected = match &entry {
                Entry::Workspace(ws) => self.selected == Some(tree::key(ws)),
                Entry::Pending(row) => row.selected,
            };
            (!group.closed || selected).then_some(VisibleRow {
                entry,
                depth: if group.closed { 0 } else { depth },
                selected,
            })
        })
    }

    fn sections(&self) -> Vec<Vec<&'a Workspace>> {
        self.groups
            .iter()
            .filter(|group| group.id != Id::Archive)
            .map(|group| {
                self.visible_rows(group)
                    .filter_map(|row| match row.entry {
                        Entry::Workspace(ws) => Some(ws),
                        Entry::Pending(_) => None,
                    })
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
            .sections()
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
pub(super) mod tests;
