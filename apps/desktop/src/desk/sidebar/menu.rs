mod items;
#[cfg(target_os = "macos")]
mod native;
mod options;
mod rows;

#[cfg(test)]
mod tests;

use super::{Action, Desk, Row};
use desktop_core::sections::Section;
use desktop_ui::section_menu::{self, Edit, MOVE_TO_SECTION, option_icon};
use gpui::{
    Context, DismissEvent, Entity, Focusable, InteractiveElement, ParentElement, Styled, Window, px,
};
use gpui_component::{
    dialog::Cancel,
    menu::{ContextMenu, ContextMenuExt, PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use rows::{Entry, Placement, Tab, Workspace};
use uuid::Uuid;

use crate::desk::popup::Menu;

const MENU_WIDTH: f32 = 173.;
const TAB_WIDTH: f32 = 157.;

#[derive(Clone)]
pub(super) enum Subject {
    Background,
    Section(Uuid),
    Heading(super::groups::Id),
    Row(Row),
}

impl Menu {
    pub(super) fn attach<E: InteractiveElement + ParentElement + Styled>(
        self,
        line: E,
        subject: Subject,
    ) -> ContextMenu<E> {
        #[cfg(target_os = "macos")]
        let (line, anchor) = native::anchor(line);
        line.context_menu(move |menu, window, cx| {
            #[cfg(target_os = "macos")]
            if self.native_sidebar(&subject, &anchor, window, cx) {
                return menu;
            }
            match &subject {
                Subject::Background => self.sidebar(menu, window, cx),
                Subject::Section(id) => self.section(*id, menu, cx),
                Subject::Heading(id) => {
                    self.cover_browser(cx);
                    self.heading_items(id, cx)
                        .into_iter()
                        .fold(menu, |m, (_, item)| m.item(item))
                }
                Subject::Row(row) if row.pane_id().is_some() => self.tab(row, menu, window, cx),
                Subject::Row(row) => self.workspace(row, menu, window, cx),
            }
        })
    }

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

    pub(super) fn tab(
        &self,
        row: &Row,
        menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        let Some(tab) = Tab::new(row, owner.read(cx), cx) else {
            return menu;
        };
        let items = tab.entries();
        if items.is_empty() {
            return menu;
        }
        self.cover_browser(cx);
        dismiss_on_navigation(&owner, Desk::destination, &menu, window, cx);
        let menu = menu.min_w(px(TAB_WIDTH)).accessibility_label("Tab");
        let single = items.len() == 1;
        items.into_iter().fold(menu, |menu, item| {
            menu.item(items::present(self.row_item(row, item, single), window, cx))
        })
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
            self.workspace_entries(&row, placement.entries(None), menu, w, cx)
        })
    }

    fn workspace_entries(
        &self,
        row: &Row,
        entries: Vec<Entry>,
        mut menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let single = !row.is_agent() && entries.len() == 1;
        for entry in entries {
            menu = match entry {
                Entry::Item(item) => {
                    menu.item(items::present(self.row_item(row, item, single), window, cx))
                }
                Entry::MoveToSection(data) => {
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
        section_menu::destinations(
            menu,
            sections,
            current,
            |item, target| self.assign_to(row, item, target),
            self.create_at(row),
        )
    }

    fn assign_to(&self, row: &Row, item: PopupMenuItem, target: Option<Uuid>) -> PopupMenuItem {
        let row = row.clone();
        self.bind(item, move |desk, w, cx| {
            row.perform(Action::Assign(target), desk, w, cx);
        })
    }

    fn create_at(&self, row: &Row) -> PopupMenuItem {
        let moving = row.clone();
        self.bind(section_menu::create(), move |desk, w, cx| {
            desk.section_prompt(None, Some(moving.clone()), w, cx)
        })
    }

    pub(super) fn workspace(
        &self,
        row: &Row,
        menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        let Some(workspace) = Workspace::new(row, owner.read(cx), cx) else {
            return menu;
        };
        self.cover_browser(cx);
        dismiss_on_navigation(&owner, Desk::destination, &menu, window, cx);
        let menu = menu
            .min_w(workspace.min_width())
            .accessibility_label("Workspace");
        self.workspace_entries(row, workspace.entries(), menu, window, cx)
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
            self.section_item(id, item, action)
        })
    }

    fn section_item(&self, id: Uuid, item: PopupMenuItem, action: Edit) -> PopupMenuItem {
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
    }
}

fn dismiss_on_navigation<T: 'static, S: PartialEq + 'static>(
    owner: &Entity<T>,
    selection: fn(&T) -> S,
    menu: &PopupMenu,
    window: &mut Window,
    cx: &mut Context<PopupMenu>,
) {
    let original = selection(owner.read(cx));
    let focus = menu.focus_handle(cx);
    let popup = cx.weak_entity();
    let observer = window.observe(owner, cx, move |owner, window, cx| {
        if selection(owner.read(cx)) == original {
            return;
        }
        if focus.is_rendered(window) {
            focus.dispatch_action(&Cancel, window, cx);
        } else {
            let _ = popup.update(cx, |_, cx| cx.emit(DismissEvent));
        }
    });
    let mut observer = Some(observer);
    cx.subscribe_self(move |_, _: &DismissEvent, _| {
        observer.take();
    })
    .detach();
}
