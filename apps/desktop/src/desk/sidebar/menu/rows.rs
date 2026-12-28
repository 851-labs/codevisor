use super::{Desk, Row, items::Item};
use crate::{
    desk::{
        commands::Command,
        popup::mark_action,
        sidebar::{
            Location,
            activity::{ActivityIndex, quiet},
        },
    },
    layout::{Layout, LocalTab, Tree},
};
use desktop_core::{
    Client, ConnectionId,
    navigation::{Attention, Pane, Session, Workspace as WorkspaceRecord},
    sections::Sections,
};
use gpui::{App, Pixels, px};
use std::{cell::LazyCell, collections::HashMap};

pub(super) enum Entry {
    Item(Item),
    MoveToSection(Sections),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Availability {
    Disabled,
    Enabled,
    Shortcut(Command),
}

#[derive(Debug, Eq, PartialEq)]
pub(super) struct Mark {
    pub connection: ConnectionId,
    pub session: String,
    pub attention: Attention,
    created_at: String,
}

#[derive(Clone, Copy)]
struct ChatOwner<'a> {
    client: &'a Client,
    server: &'a str,
}

pub(super) struct Placement {
    pub pin: Option<bool>,
    pub sections: Option<Sections>,
}

pub(super) enum Workspace {
    Archived {
        restore: bool,
        rename: Option<Row>,
    },
    Active {
        mark: Option<Mark>,
        new_tab: Availability,
        placement: Placement,
        rename: Option<Row>,
        archive: Option<Availability>,
    },
}

pub(super) struct Tab {
    pub mark: Option<Mark>,
    pub rename: Option<Row>,
    pub preview: bool,
    pub close: Option<Availability>,
}

impl Workspace {
    pub fn new(row: &Row, source: &Desk, cx: &App) -> Option<Self> {
        let desk = owner(row, source, cx)?;
        let id = row.at.workspace.as_str();
        let ws = desk.nav.workspace(id)?;
        let runner = desk.client.is_runner();
        if ws.is_archived {
            return (!runner).then(|| Self::Archived {
                restore: desk.restore_target(id, cx).is_some(),
                rename: desk.editable_workspace(id, cx).map(|_| row.clone()),
            });
        }
        if desk.offline.is_some() {
            return None;
        }

        let editable = desk.editable_workspace(id, cx).is_some();
        let rename = if runner {
            ws.main_session_id
                .as_deref()
                .and_then(|main| desk.nav.pane(main))
                .filter(|pane| pane.workspace_id == ws.id && desk.can_rename_chat(pane, cx))
                .map(|pane| Row::new(row.at.connection, ws, Some(pane)))
        } else {
            editable.then(|| row.clone())
        };
        let shortcuts = Shortcuts::new(row, source, cx);
        let can_archive = !runner || desk.runner_project().is_some();
        let idle = !desk.archives.active(id);
        Some(Self::Active {
            mark: Mark::resolve(row, source, desk, cx),
            new_tab: shortcuts.action(Command::NewTab, desk.tab_workspace(id).is_some()),
            placement: Placement::new(row, source, desk, cx),
            rename,
            archive: can_archive
                .then(|| shortcuts.action(Command::Archive, idle && (runner || editable))),
        })
    }

    pub fn min_width(&self) -> Pixels {
        match self {
            Self::Active {
                archive: Some(Availability::Shortcut(Command::Archive)),
                ..
            } => px(208.),
            _ => px(181.),
        }
    }

    pub fn entries(self) -> Vec<Entry> {
        let mut entries = Vec::new();
        match self {
            Self::Archived { restore, rename } => {
                entries.push(Entry::Item(Item::Restore(restore)));
                if let Some(target) = rename {
                    entries.extend([
                        Entry::Item(Item::Divider),
                        Entry::Item(Item::Rename(target)),
                    ]);
                }
            }
            Self::Active {
                mark,
                new_tab,
                placement,
                rename,
                archive,
            } => {
                if let Some(mark) = mark {
                    entries.extend([Entry::Item(Item::Mark(mark)), Entry::Item(Item::Divider)]);
                }
                entries.push(Entry::Item(Item::NewTab(new_tab)));
                let placement = placement.entries(rename);
                if !placement.is_empty() {
                    entries.push(Entry::Item(Item::Divider));
                    entries.extend(placement);
                }
                if let Some(state) = archive {
                    entries.extend([
                        Entry::Item(Item::Divider),
                        Entry::Item(Item::Archive(state)),
                    ]);
                }
            }
        }
        entries
    }
}

impl Placement {
    pub fn new(row: &Row, source: &Desk, desk: &Desk, cx: &App) -> Self {
        let id = row.at.workspace.as_str();
        let tree = source.listing(cx).tree;
        let sections = !desk.client.is_runner()
            && tree.is_root(&desk.machine.id, id)
            && desk.editable()
            && desk.unambiguous_member(id, cx);
        Self {
            pin: tree
                .can_pin(&desk.machine.id, id)
                .then(|| desk.state.pinned.contains(id)),
            sections: sections.then(|| source.sidebar_sections(cx)),
        }
    }

    pub fn entries(self, rename: Option<Row>) -> Vec<Entry> {
        let mut entries = Vec::new();
        if let Some(pinned) = self.pin {
            entries.push(Entry::Item(Item::Pin(pinned)));
        }
        if let Some(target) = rename {
            entries.push(Entry::Item(Item::Rename(target)));
        }
        if let Some(data) = self.sections {
            if !entries.is_empty() {
                entries.push(Entry::Item(Item::Divider));
            }
            entries.push(Entry::MoveToSection(data));
        }
        entries
    }
}

impl Tab {
    pub fn new(row: &Row, source: &Desk, cx: &App) -> Option<Self> {
        let desk = owner(row, source, cx)?;
        if row.archived() || desk.offline.is_some() {
            return None;
        }
        let pane = desk.nav.pane(row.pane_id()?)?;
        let layout = desk.state.layouts.get(&pane.workspace_id)?;
        let tab = Self::focused(layout, &pane.id)?;
        let preview = desk
            .state
            .preview(&pane.workspace_id)
            .is_some_and(|p| p.pane == pane.id);
        let close = Self::close(desk, pane, tab, cx)
            .map(|enabled| Shortcuts::new(row, source, cx).action(Command::Close, enabled));
        Some(Self {
            mark: Mark::resolve(row, source, desk, cx),
            rename: desk.can_rename_chat(pane, cx).then(|| row.clone()),
            preview,
            close,
        })
    }

    pub(super) fn focused<'a>(layout: &'a Layout, pane: &str) -> Option<&'a Tree> {
        let tab = layout.tabs.iter().find(|tab| tab.contains(pane))?;
        (layout.tab_focus(tab) == pane).then_some(tab)
    }

    fn close(desk: &Desk, pane: &Pane, tab: &Tree, cx: &App) -> Option<bool> {
        if desk.client.is_runner()
            && tab.any_pane(&|id| {
                desk.nav.pane(id).is_none_or(|p| {
                    p.session_id().is_some()
                        || !(LocalTab::matches(p) || desk.state.runner_tabs.owns(p))
                })
            })
        {
            return None;
        }
        Some(
            !desk.checking_close
                && !crate::confirm::active(cx)
                && !desk.archives.active(&pane.workspace_id)
                && !tab.any_pane(&|id| desk.opening_tabs.reserved(id)),
        )
    }

    pub fn entries(self) -> Vec<Item> {
        let mut items = Vec::new();
        if let Some(mark) = self.mark {
            items.push(Item::Mark(mark));
        }
        if self.rename.is_some() || self.preview {
            if !items.is_empty() {
                items.push(Item::Divider);
            }
            items.extend(self.rename.map(Item::Rename));
            if self.preview {
                items.push(Item::Keep);
            }
        }
        if let Some(close) = self.close {
            if !items.is_empty() {
                items.push(Item::Divider);
            }
            items.push(Item::Close(close));
        }
        items
    }
}

fn owner<'a>(row: &Row, source: &'a Desk, cx: &'a App) -> Option<&'a Desk> {
    if !source.visible || source.modal_open() {
        return None;
    }
    row.owner(source, cx)
}

impl Mark {
    pub fn current(&self, row: &Row, source: &Desk, cx: &App) -> bool {
        owner(row, source, cx)
            .and_then(|desk| Self::resolve(row, source, desk, cx))
            .as_ref()
            == Some(self)
    }

    fn resolve(row: &Row, source: &Desk, desk: &Desk, cx: &App) -> Option<Self> {
        if row.archived() || desk.offline.is_some() || desk.archives.active(&row.at.workspace) {
            return None;
        }
        let ws = unique(
            desk.nav
                .workspaces
                .iter()
                .filter(|ws| ws.id.eq_ignore_ascii_case(&row.at.workspace)),
        )?;
        let indices: HashMap<_, _> = source
            .sidebar_desks(cx)
            .map(|owner| {
                let index = LazyCell::new(move || ActivityIndex::new(&owner.nav));
                (owner.machine.id.as_str(), (owner, index))
            })
            .collect();
        let (host, index) = indices.get(ws.server_id.as_str())?;
        if host.client.connection_id() != row.at.connection {
            return None;
        }
        let lookup = |server: &str, id: &str| {
            let client = desk.session_client(Some(server))?;
            let (owner, index) = indices.get(server)?;
            if owner.client.connection_id() != client.connection_id() {
                return None;
            }
            Some((&owner.client, index.session(server, id)?))
        };
        let mark = if let Some(id) = row.pane_id() {
            let pane = unique(
                desk.nav
                    .panes
                    .iter()
                    .filter(|p| p.id.eq_ignore_ascii_case(id)),
            )?;
            Tab::focused(desk.state.layouts.get(&ws.id)?, id)?;
            let server = pane.resource_server_id.as_deref().unwrap_or(&ws.server_id);
            let (client, session) = lookup(server, pane.session_id()?)?;
            Self::for_client(client, server, session)?
        } else {
            Self::for_workspace(ws, &desk.client, index, lookup)?
        };
        let owner = source.sidebar_desk(mark.connection, cx)?;
        (!owner.loading && owner.offline.is_none()).then_some(mark)
    }

    pub(super) fn for_workspace<'a>(
        ws: &'a WorkspaceRecord,
        host: &'a Client,
        index: &ActivityIndex<'a>,
        guest: impl Fn(&str, &str) -> Option<(&'a Client, &'a Session)>,
    ) -> Option<Self> {
        let host = ChatOwner {
            client: host,
            server: &ws.server_id,
        };
        let (owner, session) = index.workspace_chat(ws, host, |server, id| {
            let (client, session) = guest(server, id)?;
            Some((ChatOwner { client, server }, session))
        })?;
        if quiet(session) {
            return None;
        }
        Self::for_client(owner.client, owner.server, session)
    }

    fn for_client(client: &Client, server: &str, session: &Session) -> Option<Self> {
        if client.is_worktree_preview() {
            return None;
        }
        Self::for_session(client.connection_id(), server, session, client.is_runner())
    }

    pub fn for_session(
        connection: ConnectionId,
        server: &str,
        session: &Session,
        runner: bool,
    ) -> Option<Self> {
        if session.is_archived
            || session.id.trim().is_empty()
            || session.server_id.as_deref().is_some_and(|id| id != server)
        {
            return None;
        }
        Some(Self {
            connection,
            session: session.id.clone(),
            attention: mark_action(session, runner)?,
            created_at: session.created_at.clone(),
        })
    }
}

fn unique<T>(mut matches: impl Iterator<Item = T>) -> Option<T> {
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

struct Shortcuts(Option<crate::desk::menu::State>);

impl Shortcuts {
    fn new(row: &Row, source: &Desk, cx: &App) -> Self {
        let active = source.bots.is_none()
            && source.selected_launch().is_none()
            && shortcut_target(
                &row.at,
                row.pane_id(),
                source.client.connection_id(),
                source.state.selected.as_deref(),
                source.layout(),
            );
        Self(active.then(|| source.menu_state(cx)))
    }

    fn action(&self, command: Command, enabled: bool) -> Availability {
        if !enabled {
            return Availability::Disabled;
        }
        if self.0.as_ref().is_some_and(|state| state.allows(command)) {
            Availability::Shortcut(command)
        } else {
            Availability::Enabled
        }
    }
}

pub(super) fn shortcut_target(
    row: &Location,
    pane: Option<&str>,
    owner: ConnectionId,
    selected: Option<&str>,
    layout: Option<&Layout>,
) -> bool {
    if row.connection != owner || selected != Some(&row.workspace) {
        return false;
    }
    pane.is_none_or(
        |id| matches!(layout.and_then(Layout::active), Some(Tree::Leaf(active)) if active == id),
    )
}
