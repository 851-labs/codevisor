mod archives;
mod placement;
mod rows;
mod saved;

use super::{
    Desk,
    activity::Status,
    tree::{self, Tree},
};
use crate::{
    desk::pending::PendingRow,
    profile::{
        Grouping, Preferences, RowDetail, ServerState,
        sidebar::workspaces::{Offer, Request},
    },
};
use anyhow::{Context, Result};
use desktop_core::{
    navigation::{Machine, Navigation, Workspace},
    sections::{Order, Sections, position},
};
use desktop_machines::{CloudArchive, SandboxGroup};
use gpui::App;
use placement::MainGroups;
use saved::Memberships;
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
    pub saved: Vec<Saved<'a>>,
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
            saved: Vec::new(),
            closed,
            more: false,
        }
    }
}

pub(super) struct Saved<'a> {
    pub offer: &'a Offer,
    pub request: Request,
}

pub(super) struct Listing<'a> {
    archived: Vec<archives::Row<'a>>,
    pub tree: Tree<'a>,
    pub groups: Vec<Group<'a>>,
    pub new_chat_selected: bool,
    selected: Option<tree::Key<'a>>,
    pending: HashMap<Id, Vec<PendingRow>>,
    replacements: HashMap<tree::Key<'a>, PendingRow>,
}

pub(super) enum Entry<'a, 'p> {
    Saved(&'p Saved<'a>),
    CloudArchive(&'a desktop_machines::CloudArchive),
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
    pub local: Option<super::roster::Local>,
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

impl Desk {
    pub(in crate::desk) fn palette_workspaces<'a>(&'a self, cx: &'a App) -> Vec<&'a Workspace> {
        self.workspace_listing(None, cx).destinations()
    }

    pub(super) fn workspace_listing<'a>(
        &'a self,
        limit: Option<usize>,
        cx: &'a App,
    ) -> Listing<'a> {
        self.workspace_listing_for(self, limit, cx)
    }

    pub(super) fn workspace_listing_for<'a>(
        &'a self,
        active: &'a Desk,
        limit: Option<usize>,
        cx: &'a App,
    ) -> Listing<'a> {
        let mut sources = self.sidebar_sources(cx);
        let state = &self.sidebar_host(cx).state;
        let mut pending = if limit.is_some() {
            self.pending_rows(cx)
        } else {
            Vec::new()
        };
        let connection = active.client.connection_id();
        if connection != self.client.connection_id() {
            sources.sort_by_key(|s| s.machine.id != active.machine.id);
            for row in &mut pending {
                row.selected = row.owner == connection && active.selected_launch() == Some(row.id);
            }
        }
        Listing::with_saved(
            &sources,
            state,
            limit,
            pending,
            active.workspace_offers(),
            &active.profile.read(cx).preferences,
            active
                .cloud_archives
                .iter()
                .filter(|item| active.archive_visible(item)),
        )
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
                local: None,
                sandbox: None,
            }],
            state,
            archive_limit,
            pending,
        )
    }

    #[cfg(test)]
    pub(super) fn fleet(
        sources: &[Source<'a>],
        state: &'a ServerState,
        archive_limit: Option<usize>,
        pending: Vec<PendingRow>,
    ) -> Self {
        Self::with_saved(
            sources,
            state,
            archive_limit,
            pending,
            &[],
            &Preferences::default(),
            std::iter::empty(),
        )
    }

    fn with_saved(
        sources: &[Source<'a>],
        state: &'a ServerState,
        archive_limit: Option<usize>,
        pending: Vec<PendingRow>,
        offers: &'a [Offer],
        preferences: &Preferences,
        kept: impl Iterator<Item = &'a CloudArchive>,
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
        let disconnected = offers
            .iter()
            .filter(|offer| !machines.contains_key(offer.owner().server.as_str()));
        let saved: Vec<_> = disconnected
            .clone()
            .filter(|offer| !offer.rows().is_empty())
            .collect();
        let memberships = Memberships::new(sections, sources, &saved);
        let mut pinned = Group::new(Id::Pinned, "Pinned", state);
        let grouping = state.effective_grouping(sources, offers);
        let mut main = MainGroups::new(
            sources,
            state,
            grouping,
            archive_limit.is_none(),
            saved.len(),
        );
        let mut groups = Vec::new();
        let mut custom: Vec<_> = sections
            .items
            .iter()
            .map(|s| Group::new(Id::Custom(s.id), s.name.clone(), state))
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
            } else if let Some(i) = memberships.section(&ws.id) {
                custom[i].roots.push(ws);
            } else {
                main.group(source, Some(&ws.project_id), None)
                    .roots
                    .push(ws);
            }
        }
        if archive_limit.is_some() {
            for &offer in &saved {
                main.place_saved(offer, preferences, &memberships, &mut pinned, &mut custom);
            }
        }
        if !pinned.roots.is_empty() || !pinned.saved.is_empty() {
            groups.push(pinned);
        }
        if !tree.roots.is_empty()
            || !by_group.is_empty()
            || (archive_limit.is_some() && !saved.is_empty())
        {
            groups.extend(custom);
            main.append(&mut groups);
        }
        let mut listing = Self {
            archived: Vec::new(),
            tree,
            groups,
            new_chat_selected,
            selected,
            pending: by_group,
            replacements,
        };
        if let Some(limit) = archive_limit {
            listing.append_archives(sources, state, limit, kept, disconnected);
        }
        listing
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
    order_among(moving, &group.roots, anchor, after)
}

pub(super) fn order_among(
    moving: &Workspace,
    siblings: &[&Workspace],
    anchor: tree::Key<'_>,
    after: bool,
) -> Result<Option<Order>> {
    let others: Vec<_> = siblings
        .iter()
        .copied()
        .filter(|w| tree::key(w) != tree::key(moving))
        .collect();
    let i = others
        .iter()
        .position(|w| tree::key(w) == anchor)
        .context("The destination has moved")?
        + usize::from(after);
    if siblings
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

pub(super) fn row_status(state: &ServerState, status: Option<Status>) -> Option<Status> {
    status.filter(|_| state.row_details.contains(&RowDetail::Status))
}

pub(super) fn subtitle<'a>(
    state: &ServerState,
    ws: &Workspace,
    group: &Id,
    project_name: impl FnOnce() -> Option<&'a str>,
    branch: Option<&str>,
) -> String {
    let shows = |detail| state.row_details.contains(&detail);
    let names_project =
        state.grouping == Grouping::Project && *group != Id::Pinned && !ws.is_archived;
    let project = if shows(RowDetail::Project) && !names_project {
        project_name()
    } else {
        None
    };
    let branch = branch.filter(|_| shows(RowDetail::Branch));
    let handle = (shows(RowDetail::Handle) && ws.handle != ws.name).then_some(ws.handle.as_str());

    let mut parts = Vec::new();
    for value in [project, branch, handle].into_iter().flatten() {
        if !value.is_empty() && !parts.contains(&value) {
            parts.push(value);
        }
    }
    parts.join(" · ")
}

#[cfg(test)]
pub(super) mod tests;
