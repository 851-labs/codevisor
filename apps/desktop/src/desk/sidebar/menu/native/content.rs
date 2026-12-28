use super::super::{
    Desk, Entry, Menu, Row, Subject, Tab, Workspace, items::Item, options, rows::Availability,
};
use crate::desk::commands::Command;
use desktop_core::sections::Sections;
use desktop_ui::section_menu::{self, MOVE_TO_SECTION, SectionEntry};
use gpui::{Action, App, ClickEvent, Window};
use gpui_component::menu::PopupMenuItem;
use serde::Serialize;
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Default)]
pub(super) struct Content {
    rows: Vec<Line>,
    items: Vec<PopupMenuItem>,
    sections: Vec<Uuid>,
    divider: bool,
}

#[derive(Serialize, PartialEq, Eq)]
struct Line {
    title: String,
    symbol: &'static str,
    shortcut: &'static str,
    divider: bool,
    enabled: bool,
    checked: bool,
    parent: usize,
}

fn shortcut(action: &dyn Action) -> &'static str {
    match action.as_any().downcast_ref::<Command>() {
        Some(Command::Archive) => "⇧⌘A",
        Some(Command::Close) => "⌘W",
        Some(Command::NewTab) => "⌘T",
        _ => "",
    }
}

impl Content {
    pub(super) fn build(
        menu: &Menu,
        subject: &Subject,
        desk: &Desk,
        extended: bool,
        cx: &App,
    ) -> Option<Self> {
        if !desk.visible || desk.modal_open() || desk.bots.is_some() || cx.has_active_drag() {
            return None;
        }
        let mut result = Self::default();
        match subject {
            Subject::Background => {
                result.push(
                    0,
                    "folder.badge.plus",
                    menu.create().disabled(!desk.editable()),
                );
                result.divider = true;
                for group in
                    options::submenus(desk.sidebar_grouping(cx), &desk.sidebar_host(cx).state)
                {
                    let parent = result.submenu(group.label, group.symbol);
                    for (symbol, item) in group.items(menu) {
                        result.push(parent, symbol, item);
                    }
                }
            }
            Subject::Section(id) => {
                let sections = desk.sidebar_sections(cx).items;
                let section = sections.iter().find(|s| s.id == *id)?;
                if !desk.editable() {
                    return None;
                }
                result.sections.extend(sections.iter().map(|s| s.id));
                for (symbol, item) in section_menu::menu_items(&sections, section, |item, edit| {
                    menu.section_item(*id, item, edit)
                }) {
                    result.push(0, symbol, item);
                }
            }
            Subject::Heading(id) => {
                for (symbol, item) in menu.heading_items(id, cx) {
                    result.push(0, symbol, item);
                }
            }
            Subject::Row(row) => {
                let entries = if row.pane_id().is_some() {
                    Tab::new(row, desk, cx)?
                        .entries()
                        .into_iter()
                        .map(Entry::Item)
                        .collect()
                } else {
                    Workspace::new(row, desk, cx)?.entries()
                };
                result.row(menu, row, entries, extended);
            }
        }
        (!result.rows.is_empty()).then_some(result)
    }

    fn row(&mut self, menu: &Menu, row: &Row, entries: Vec<Entry>, extended: bool) {
        let show_new_tab = extended
            || entries
                .iter()
                .all(|entry| matches!(entry, Entry::Item(Item::NewTab(_) | Item::Divider)));
        let compact_tab = !extended
            && row.pane_id().is_some()
            && entries
                .iter()
                .any(|entry| matches!(entry, Entry::Item(Item::Close(_))));
        for entry in entries {
            match entry {
                Entry::Item(Item::NewTab(_)) if !show_new_tab => {}
                Entry::Item(Item::Keep | Item::Rename(_)) if compact_tab => {}
                Entry::Item(item) => {
                    let item = match item {
                        Item::Close(Availability::Enabled) => {
                            Item::Close(Availability::Shortcut(Command::Close))
                        }
                        other => other,
                    };
                    self.push(0, item.symbol(), menu.row_item(row, item, false));
                }
                Entry::MoveToSection(data) => self.destinations(menu, row, data),
            }
        }
    }

    fn destinations(&mut self, menu: &Menu, row: &Row, data: Sections) {
        self.sections.extend(data.items.iter().map(|s| s.id));
        let parent = self.submenu(MOVE_TO_SECTION, "folder");
        let current = data.membership(&row.at.workspace);
        for entry in section_menu::section_entries(&data.items, current) {
            match entry {
                SectionEntry::Choice {
                    label,
                    target,
                    checked,
                } => {
                    let item = PopupMenuItem::new(label.to_owned()).checked(checked);
                    self.push(parent, "", menu.assign_to(row, item, target));
                }
                SectionEntry::Divider => self.divider = true,
                SectionEntry::Create => self.push(parent, "folder.badge.plus", menu.create_at(row)),
            }
        }
    }

    fn submenu(&mut self, title: &'static str, symbol: &'static str) -> usize {
        self.push(0, symbol, PopupMenuItem::new(title));
        self.rows.len()
    }

    fn push(&mut self, parent: usize, symbol: &'static str, item: PopupMenuItem) {
        let line = match &item {
            PopupMenuItem::Separator => {
                self.divider = true;
                return;
            }
            PopupMenuItem::Item {
                label,
                action,
                disabled,
                checked,
                ..
            }
            | PopupMenuItem::ElementItem {
                accessibility_label: Some(label),
                action,
                disabled,
                checked,
                ..
            } => Line {
                title: label.to_string(),
                symbol,
                shortcut: action.as_deref().map(shortcut).unwrap_or_default(),
                divider: std::mem::take(&mut self.divider)
                    && self.rows.iter().any(|row| row.parent == parent),
                enabled: !disabled,
                checked: *checked,
                parent,
            },
            _ => return,
        };
        self.rows.push(line);
        self.items.push(item);
    }

    pub(super) fn encode(&self) -> Option<Vec<u8>> {
        if self.rows.is_empty() || self.rows.len() > 256 {
            return None;
        }
        let data = serde_json::to_vec(&self.rows).ok()?;
        (data.len() <= 256 * 1024).then_some(data)
    }

    pub(super) fn matches(&self, other: &Self) -> bool {
        self.rows == other.rows && self.sections == other.sections
    }

    fn selected(&self, tag: u64) -> Option<&PopupMenuItem> {
        let index = usize::try_from(tag.checked_sub(2)?).ok()?;
        if !self.rows.get(index)?.enabled || self.rows.iter().any(|item| item.parent == index + 1) {
            return None;
        }
        self.items.get(index)
    }

    pub(super) fn invoke(&self, tag: u64, window: &mut Window, cx: &mut App) {
        if let Some(
            PopupMenuItem::Item {
                handler: Some(handler),
                ..
            }
            | PopupMenuItem::ElementItem {
                handler: Some(handler),
                ..
            },
        ) = self.selected(tag)
        {
            handler(&ClickEvent::default(), window, cx);
        }
    }
}
