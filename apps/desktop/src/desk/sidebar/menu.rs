mod options;

#[cfg(test)]
mod tests;

use super::{Action, Row, workspace::pin_menu_item};
use desktop_core::sections::{Section, Sections};
use desktop_ui::section_menu::{self, Edit, MOVE_TO_SECTION, option_icon};
use gpui::{Context, Window};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;
use uuid::Uuid;

use crate::desk::popup::Menu;

const MENU_WIDTH: f32 = 173.;

struct Placement {
    pinned: bool,
    can_pin: bool,
    sections: Option<Sections>,
}

enum PlacementEntry<T> {
    Pin { pinned: bool, enabled: bool },
    Rename(T),
    Divider,
    MoveToSection(Sections),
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

    fn entries<T>(self, agent: bool, rename: Option<T>) -> impl Iterator<Item = PlacementEntry<T>> {
        let pin = self.can_pin || !agent;
        let divider = self.sections.is_some() && (pin || rename.is_some());
        [
            pin.then_some(PlacementEntry::Pin {
                pinned: self.pinned,
                enabled: self.can_pin,
            }),
            rename.map(PlacementEntry::Rename),
            divider.then_some(PlacementEntry::Divider),
            self.sections.map(PlacementEntry::MoveToSection),
        ]
        .into_iter()
        .flatten()
    }
}

impl Menu {
    fn create(&self) -> PopupMenuItem {
        let item = section_menu::create();
        self.bind(item, move |desk, window, cx| {
            desk.section_prompt(None, None, window, cx)
        })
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
        let submenus = options::submenus(desk.sidebar_grouping(cx), &desk.sidebar_host(cx).state);
        let mut menu = menu
            .min_w(section_menu::content_width(MENU_WIDTH))
            .accessibility_label("Sidebar")
            .item(self.create().disabled(!desk.editable()))
            .separator();
        for submenu in submenus {
            let actions = self.clone();
            menu = menu.submenu_with_icon(
                Some(option_icon(submenu.icon)),
                submenu.label,
                w,
                cx,
                move |menu, _, _| submenu.populate(menu, &actions),
            );
        }
        menu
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
        let label = if row.pane_id().is_some() {
            "Rename Chat…"
        } else {
            "Rename"
        };
        self.item(label, move |desk, w, cx| target.rename(desk, w, cx))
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
            self.placement(&row, placement, None, menu, w, cx)
        })
    }

    fn placement(
        &self,
        row: &Row,
        placement: Placement,
        rename: Option<&Row>,
        mut menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        for entry in placement.entries(row.is_agent(), rename) {
            menu = match entry {
                PlacementEntry::Pin { pinned, enabled } => {
                    let (label, icon) = pin_menu_item(pinned);
                    menu.item(
                        self.row_item(label, row, Action::Pin { was_pinned: pinned })
                            .icon(option_icon(icon))
                            .disabled(!enabled),
                    )
                }
                PlacementEntry::Rename(target) => menu.item(self.rename_item(target)),
                PlacementEntry::Divider => menu.separator(),
                PlacementEntry::MoveToSection(data) => {
                    let current = data.membership(&row.at.workspace);
                    let actions = self.clone();
                    let row = row.clone();
                    menu.submenu_with_icon(
                        Some(option_icon(IconName::Folder)),
                        MOVE_TO_SECTION,
                        window,
                        cx,
                        move |menu, _, _| actions.move_to(menu, &row, &data.items, current),
                    )
                }
            };
        }
        menu
    }

    fn move_to(
        &self,
        menu: PopupMenu,
        row: &Row,
        sections: &[Section],
        current: Option<Uuid>,
    ) -> PopupMenu {
        let moving = row.clone();
        let create = self.bind(section_menu::create(), move |desk, w, cx| {
            desk.section_prompt(None, Some(moving.clone()), w, cx)
        });
        section_menu::destinations(
            menu,
            sections,
            current,
            |item, target| {
                let row = row.clone();
                self.bind(item, move |desk, w, cx| {
                    row.perform(Action::Assign(target), desk, w, cx);
                })
            },
            create,
        )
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
        let runner = desk.client.is_runner();
        if ws.is_archived {
            if runner {
                return menu;
            }
            if !desk.nav.project(&ws.project_id).is_some_and(|p| p.is_bot) {
                menu = menu.item(self.rename_item(row)).separator();
            }
            return menu.item(
                self.row_item("Restore", row, Action::Restore)
                    .icon(option_icon(IconName::ArchiveRestore))
                    .disabled(desk.restore_target(id, cx).is_none()),
            );
        }

        menu = menu
            .min_w(section_menu::content_width(208.))
            .item(
                self.row_item("New Tab", row, Action::NewTab)
                    .icon(option_icon(IconName::Plus)),
            )
            .separator();
        if let Some(session) = desk.nav.main_session(ws)
            && let Some(attention) = session.attention().filter(|a| !runner || a.unread)
        {
            menu = menu
                .item(self.mark(desk.client.connection_id(), session.id.clone(), attention))
                .separator();
        }

        let primary = ws
            .main_session_id
            .as_deref()
            .filter(|_| runner)
            .and_then(|main| desk.nav.pane(main))
            .filter(|pane| pane.workspace_id == ws.id && desk.can_rename_chat(pane, cx))
            .map(|pane| Row::new(row.at.connection, ws, Some(pane)));
        let rename = if runner { primary.as_ref() } else { Some(row) };
        let can_archive = !runner || desk.runner_project().is_some();
        let placement = Placement::new(row, source, desk, cx);
        menu = self.placement(row, placement, rename, menu, window, cx);
        if !can_archive {
            return menu;
        }
        let target = row.clone();
        menu.separator().item(
            self.item("Archive", move |desk, w, cx| target.archive(desk, w, cx))
                .icon(option_icon(IconName::Archive)),
        )
    }

    pub fn section(&self, id: Uuid, menu: PopupMenu, cx: &mut Context<PopupMenu>) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let sections = desk.sidebar_sections(cx).items;
        let Some(section) = sections.iter().find(|s| s.id == id) else {
            return menu;
        };
        if !desk.editable() {
            return menu.label("Sections unavailable");
        }
        section_menu::management(menu, &sections, section, |item, action| {
            self.bind(item, move |desk, w, cx| match action {
                Edit::Rename => desk.section_prompt(Some(id), None, w, cx),
                Edit::Delete => {
                    let changes = desk.sidebar_sections(cx).delete(id);
                    desk.commit_sections(Ok(changes), None, None, cx);
                }
                Edit::Move(direction) => {
                    let data = desk.sidebar_sections(cx);
                    if let Some(target) = direction.target(&data.items, id) {
                        desk.commit_sections(data.reorder(id, target), None, None, cx);
                    }
                }
            })
        })
    }
}
