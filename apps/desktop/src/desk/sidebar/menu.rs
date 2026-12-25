use super::{Action, Row, groups::Id};
use crate::profile::{Grouping, RowDetail};
use gpui::{Context, Window};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;
use uuid::Uuid;

use crate::desk::popup::Menu;

struct Placement {
    pinned: bool,
    can_pin: bool,
    sections: Option<desktop_core::sections::Sections>,
}

impl Placement {
    fn new(row: &Row, source: &super::Desk, desk: &super::Desk, cx: &gpui::App) -> Self {
        let id = row.at.workspace.as_str();
        let tree = source.listing(cx).tree;
        Self {
            pinned: desk.state.pinned.contains(id),
            can_pin: tree.can_pin(&desk.machine.id, id),
            sections: (tree.is_root(&desk.machine.id, id)
                && desk.editable()
                && desk.unambiguous_member(id, cx))
            .then(|| source.sidebar_sections(cx)),
        }
    }
}

impl Menu {
    fn create(&self) -> PopupMenuItem {
        self.item("New Section…", move |desk, window, cx| {
            desk.section_prompt(None, None, window, cx)
        })
        .icon(IconName::FolderPlus)
    }

    pub fn sidebar(
        &self,
        menu: PopupMenu,
        w: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let selected = desk.sidebar_grouping(cx);
        let details = desk.sidebar_host(cx).state.row_details.clone();
        let grouping = self.clone();
        let rows = self.clone();
        menu.item(self.create().disabled(!desk.editable()))
            .separator()
            .submenu("Grouping", w, cx, move |mut menu, _, _| {
                for (option, title) in [
                    (Grouping::Flat, "None"),
                    (Grouping::Project, "Project"),
                    (Grouping::Machine, "Machine"),
                ] {
                    menu = menu.item(
                        grouping
                            .item(title, move |desk, _, cx| {
                                desk.edit_sidebar(cx, |state| {
                                    state.grouping = option;
                                    state.grouping_explicit = true;
                                    state.collapsed.remove(&Id::List.key());
                                });
                            })
                            .checked(selected == option),
                    );
                }
                menu
            })
            .submenu("Row Details", w, cx, move |mut menu, _, _| {
                for detail in RowDetail::ALL {
                    let label = match detail {
                        RowDetail::PullRequest => "PR",
                        RowDetail::Machine => "Machine",
                        RowDetail::Status => "Status",
                        RowDetail::Project => "Project",
                        RowDetail::Branch => "Branch",
                        RowDetail::Handle => "Handle",
                    };
                    if detail == RowDetail::Status {
                        menu = menu.separator();
                    }
                    menu = menu.item(
                        rows.item(label, move |desk, _, cx| {
                            desk.edit_sidebar(cx, |state| {
                                if !state.row_details.remove(&detail) {
                                    state.row_details.insert(detail);
                                }
                            });
                        })
                        .checked(details.contains(&detail)),
                    );
                }
                menu
            })
    }

    fn row_item(
        &self,
        label: impl Into<gpui::SharedString>,
        row: &Row,
        action: Action,
    ) -> PopupMenuItem {
        let target = row.clone();
        self.item(label, move |desk, window, cx| {
            target.perform(action.clone(), desk, window, cx)
        })
    }

    fn rename_item(&self, row: &Row) -> PopupMenuItem {
        let target = row.clone();
        self.item(
            if row.pane_id().is_some() {
                "Rename Chat…"
            } else {
                "Rename…"
            },
            move |desk, w, cx| {
                if target.owner(desk, cx).is_none() {
                    return;
                }
                if let Some(pane) = target.pane_id() {
                    desk.rename_chat_on(target.at.connection, pane, w, cx);
                } else {
                    desk.rename_workspace_on(target.at.connection, &target.at.workspace, w, cx);
                }
            },
        )
        .icon(IconName::Pencil)
    }

    pub(super) fn tab(
        &self,
        row: &Row,
        mut menu: PopupMenu,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let Some(desk) = row.owner(owner.read(cx), cx) else {
            return menu;
        };
        let Some(pane) = row.pane_id().and_then(|id| desk.nav.pane(id)) else {
            return menu;
        };
        if desk.can_rename_chat(pane, cx) {
            menu = menu.item(self.rename_item(row));
        }
        if let Some(item) = self.pane_mark(desk, pane, cx) {
            menu = menu.item(item).separator();
        }
        if desk
            .state
            .preview(&pane.workspace_id)
            .is_some_and(|p| p.pane == pane.id)
        {
            menu = menu.item(
                self.row_item("Keep Tab", row, Action::Keep)
                    .icon(IconName::Pin),
            );
        }
        if desk.client.is_runner() && pane.session_id().is_some() {
            return menu;
        }
        menu.item(
            self.row_item("Close Tab", row, Action::Close)
                .icon(IconName::X),
        )
    }

    pub(in crate::desk) fn agent_workspaces(self) -> desktop_inspector::AgentWorkspaceMenu {
        desktop_inspector::AgentWorkspaceMenu::new(move |target, menu, w, cx| {
            let Some(owner) = self.0.upgrade() else {
                return menu;
            };
            self.cover_browser(cx);
            let source = owner.read(cx);
            let Some(row) = source
                .sidebar_desk(target.connection(), cx)
                .and_then(|desk| Row::agent(target, desk))
            else {
                return menu;
            };
            let Some(desk) = row.owner(source, cx) else {
                return menu;
            };
            if !source.visible || source.modal_open() || desk.offline.is_some() {
                return menu;
            }
            let placement = Placement::new(&row, source, desk, cx);
            self.placement(&row, placement, menu, w, cx)
        })
    }

    fn placement(
        &self,
        row: &Row,
        placement: Placement,
        mut menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let id = row.at.workspace.as_str();
        let Placement {
            pinned,
            can_pin,
            sections,
        } = placement;
        if can_pin || !row.is_agent() {
            menu = menu.item(
                self.row_item(
                    if pinned { "Unpin" } else { "Pin" },
                    row,
                    Action::Pin { was_pinned: pinned },
                )
                .icon(IconName::Pin)
                .disabled(!can_pin),
            );
        }
        if let Some(data) = sections {
            let current = data.membership(id);
            let entries = self.clone();
            let row = row.clone();
            menu = menu.submenu_with_icon(
                Some(IconName::Folder.into()),
                "Move to Section",
                window,
                cx,
                move |mut menu, _, _| {
                    let target = |title: String, custom: Option<Uuid>| {
                        entries
                            .row_item(title, &row, Action::Assign(custom))
                            .checked(current == custom)
                    };
                    menu = menu.item(target("No Section".into(), None)).separator();
                    for section in &data.items {
                        menu = menu.item(target(section.name.clone(), Some(section.id)));
                    }
                    let row = row.clone();
                    menu.separator().item(
                        entries
                            .item("New Section…", move |desk, w, cx| {
                                desk.section_prompt(None, Some(row.clone()), w, cx)
                            })
                            .icon(IconName::FolderPlus),
                    )
                },
            );
        }
        menu
    }

    pub(super) fn workspace(
        &self,
        row: &Row,
        mut menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let source = owner.read(cx);
        let Some(desk) = row.owner(source, cx) else {
            return menu;
        };
        let id = row.at.workspace.as_str();
        let Some(ws) = desk.nav.workspace(id) else {
            return menu;
        };
        let archived = ws.is_archived;
        let runner = desk.client.is_runner();
        let runner_project = runner && desk.runner_project().is_some();
        let rename = !archived || !desk.nav.project(&ws.project_id).is_some_and(|p| p.is_bot);
        let restore = archived && desk.restore_target(id, cx).is_some();
        if !archived {
            menu = menu
                .item(
                    self.row_item("New Tab", row, Action::NewTab)
                        .icon(IconName::Plus),
                )
                .separator();
            if let Some(session) = desk.nav.main_session(ws)
                && let Some(attention) = session
                    .attention()
                    .filter(|a| !desk.client.is_runner() || a.unread)
            {
                menu = menu.item(self.mark(
                    desk.client.connection_id(),
                    session.id.clone(),
                    attention,
                ));
            }
            let rename_primary = ws
                .main_session_id
                .as_deref()
                .filter(|_| runner)
                .and_then(|main| desk.nav.pane(main))
                .filter(|pane| pane.workspace_id == ws.id && desk.can_rename_chat(pane, cx))
                .map(|pane| Row::new(row.at.connection, ws, Some(pane)));
            let placement = Placement::new(row, source, desk, cx);
            menu = self.placement(row, placement, menu, window, cx);
            if let Some(primary) = rename_primary {
                menu = menu.item(self.rename_item(&primary));
            }
        }
        if runner {
            if archived || !runner_project {
                return menu;
            }
        } else if rename {
            menu = menu.item(self.rename_item(row));
        }
        let archive = if archived {
            self.row_item("Restore", row, Action::Restore)
                .disabled(!restore)
        } else {
            let target = row.clone();
            self.item("Archive…", move |desk, w, cx| {
                if target.owner(desk, cx).is_none() {
                    return;
                }
                desk.archive_workspace_on(target.at.connection, &target.at.workspace, w, cx);
            })
        };
        menu.separator().item(archive.icon(IconName::Archive))
    }

    pub fn section(&self, id: Uuid, mut menu: PopupMenu, cx: &mut Context<PopupMenu>) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let sections = desk.sidebar_sections(cx).items;
        let Some(i) = sections.iter().position(|s| s.id == id) else {
            return menu;
        };
        if !desk.editable() {
            return menu.label("Sections unavailable");
        }
        menu = menu.item(
            self.item("Rename Section…", move |desk, w, cx| {
                desk.section_prompt(Some(id), None, w, cx)
            })
            .icon(IconName::Pencil),
        );
        for (label, delta, disabled) in [
            ("Move Up", -1, i == 0),
            ("Move Down", 1, i + 1 == sections.len()),
        ] {
            menu = menu.item(
                self.item(label, move |desk, _, cx| {
                    let data = desk.sidebar_sections(cx);
                    if let Some(index) = data.items.iter().position(|s| s.id == id) {
                        desk.commit_sections(
                            data.reorder(id, index.saturating_add_signed(delta)),
                            None,
                            None,
                            cx,
                        );
                    }
                })
                .disabled(disabled),
            );
        }
        menu.separator().item(
            self.item("Delete Section", move |desk, _, cx| {
                let changes = desk.sidebar_sections(cx).delete(id);
                desk.commit_sections(Ok(changes), None, None, cx);
            })
            .icon(IconName::Trash)
            .danger(),
        )
    }
}
