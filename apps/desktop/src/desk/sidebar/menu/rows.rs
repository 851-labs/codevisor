use super::{Desk, Row, items::Item};
use crate::{
    desk::{commands::Command, sidebar::Location},
    layout::{Layout, LocalTab, Tree},
};
use desktop_core::{
    ConnectionId,
    navigation::{Attention, Pane, Session},
    sections::Sections,
};
use gpui::{App, Pixels, px};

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
            mark: Mark::resolve(row, desk, cx),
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
        let tab = layout.tabs.iter().find(|tab| tab.contains(&pane.id))?;
        if layout.tab_focus(tab) != pane.id {
            return None;
        }
        let preview = desk
            .state
            .preview(&pane.workspace_id)
            .is_some_and(|p| p.pane == pane.id);
        let close = Self::close(desk, pane, tab, cx)
            .map(|enabled| Shortcuts::new(row, source, cx).action(Command::Close, enabled));
        Some(Self {
            mark: Mark::resolve(row, desk, cx),
            rename: desk.can_rename_chat(pane, cx).then(|| row.clone()),
            preview,
            close,
        })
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
            .and_then(|desk| Self::resolve(row, desk, cx))
            .as_ref()
            == Some(self)
    }

    fn resolve(row: &Row, desk: &Desk, cx: &App) -> Option<Self> {
        if row.archived() || desk.offline.is_some() {
            return None;
        }
        if let Some(id) = row.pane_id() {
            let pane = desk.nav.pane(id)?;
            let (client, session) = desk.chat_owner(pane, cx)?;
            let server = pane
                .resource_server_id
                .as_deref()
                .unwrap_or(&desk.machine.id);
            return Self::for_session(client.connection_id(), server, &session, client.is_runner());
        }
        let ws = desk.nav.workspace(&row.at.workspace)?;
        let session = desk.nav.main_session(ws)?;
        if session
            .workspace_id
            .as_ref()
            .is_some_and(|id| !id.eq_ignore_ascii_case(&ws.id))
        {
            return None;
        }
        Self::for_session(
            row.at.connection,
            &ws.server_id,
            session,
            desk.client.is_runner(),
        )
    }

    pub fn for_session(
        connection: ConnectionId,
        server: &str,
        session: &Session,
        runner: bool,
    ) -> Option<Self> {
        if session.is_archived || session.server_id.as_deref().is_some_and(|id| id != server) {
            return None;
        }
        Some(Self {
            connection,
            session: session.id.clone(),
            attention: session.attention().filter(|a| a.unread || !runner)?,
        })
    }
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
