use super::{Desk, Id};
use crate::controls::focus_ring;
use desktop_core::ConnectionId;
use desktop_ui::Activate;
use gpui::{
    App, Context, Div, FocusHandle, KeyDownEvent, ScrollHandle, Stateful, Window, prelude::*,
};
use gpui_component::{ActiveTheme, WindowExt};
use std::collections::HashMap;
use uuid::Uuid;

pub(in crate::desk) trait SidebarButton {
    fn on_sidebar_action(
        self,
        cx: &Context<Desk>,
        action: impl Fn(&mut Desk, &gpui::ClickEvent, &mut Window, &mut Context<Desk>) + 'static,
    ) -> Self;
}

impl SidebarButton for Stateful<Div> {
    fn on_sidebar_action(
        self,
        cx: &Context<Desk>,
        action: impl Fn(&mut Desk, &gpui::ClickEvent, &mut Window, &mut Context<Desk>) + 'static,
    ) -> Self {
        self.on_activate(cx.listener(move |desk, event, w, cx| {
            if desk.can_use_sidebar(cx) && !w.has_active_dialog(cx) {
                action(desk, event, w, cx);
            }
        }))
    }
}

#[cfg(test)]
mod tests;

#[derive(Eq, PartialEq, Hash)]
pub(super) enum Key {
    Server,
    NewChat,
    Header(Id),
    Pending(ConnectionId, Uuid),
    Saved(String, String),
    CloudArchive(String),
    Workspace(ConnectionId, String),
    Tab(ConnectionId, String, String),
    More,
}

impl Key {
    fn hover_tint(&self, active: bool, selected: bool) -> bool {
        active
            && !selected
            && matches!(
                self,
                Self::NewChat
                    | Self::Pending(..)
                    | Self::Saved(..)
                    | Self::CloudArchive(_)
                    | Self::Workspace(..)
                    | Self::Tab(..)
            )
    }

    fn show_keyboard_actions(
        &self,
        focused: bool,
        keyboard_input: bool,
        was_showing: bool,
    ) -> bool {
        let retain_actions = was_showing && matches!(self, Self::Workspace(..));
        focused && (keyboard_input || retain_actions)
    }
}

#[derive(Default)]
pub(super) struct Keyboard {
    rows: Vec<(Key, Controls)>,
    previous: HashMap<Key, Controls>,
    hovered: Option<FocusHandle>,
    last: Option<usize>,
}

pub(super) struct Frame<'a> {
    keys: &'a mut Keyboard,
    window: &'a Window,
    in_list: bool,
    new_chat: usize,
}

pub(super) struct Controls {
    primary: FocusHandle,
    actions: Vec<(Slot, FocusHandle)>,
    visible: usize,
    show_action: bool,
    hover_tint: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Reveal {
    Idle,
    Pointer,
    Keyboard,
}

impl Reveal {
    pub fn for_row(active: bool, hovered: bool, keyboard: bool) -> Self {
        match (active, hovered, keyboard) {
            (true, _, true) => Self::Keyboard,
            (true, true, _) => Self::Pointer,
            _ => Self::Idle,
        }
    }
}

pub(super) struct RowControls<'a> {
    pub keys: &'a mut Controls,
    pub selected: bool,
    pub reveal: Reveal,
}

impl RowControls<'_> {
    pub fn primary(&self, line: Stateful<Div>, cx: &Context<Desk>) -> Stateful<Div> {
        let handle = self.keys.primary.clone();
        self.keys
            .primary(line, cx)
            .on_hover(cx.listener(move |desk, inside: &bool, _, cx| {
                let mut keyboard = desk.sections.keyboard.borrow_mut();
                let hovered = keyboard.hovered.as_ref() == Some(&handle);
                if hovered == *inside {
                    return;
                }
                keyboard.hovered = inside.then(|| handle.clone());
                cx.notify();
            }))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Slot {
    Secondary,
    Pin,
    Rename,
    Archive,
    Restore,
}

impl Controls {
    fn handles(&self) -> impl Iterator<Item = &FocusHandle> {
        std::iter::once(&self.primary)
            .chain(self.actions[..self.visible].iter().map(|(_, focus)| focus))
    }

    fn focused(&self, window: &Window) -> bool {
        self.handles().any(|f| f.is_focused(window))
    }

    pub fn primary(&self, row: Stateful<Div>, cx: &App) -> Stateful<Div> {
        let row = row.when(self.hover_tint, |row| {
            row.hover(|style| style.bg(cx.theme().muted_foreground.opacity(0.12)))
        });
        focus_ring(row.track_focus(&self.primary), cx)
    }

    pub fn action(&mut self, button: Stateful<Div>, cx: &App) -> Stateful<Div> {
        self.named_action(Slot::Secondary, button, cx)
    }

    pub fn named_action(&mut self, slot: Slot, button: Stateful<Div>, cx: &App) -> Stateful<Div> {
        let index = self.visible;
        if let Some(found) = self.actions.iter().position(|(key, _)| *key == slot) {
            debug_assert!(found >= index);
            self.actions.swap(index, found);
        } else {
            self.actions.insert(index, (slot, cx.focus_handle()));
        }
        self.visible += 1;
        let focus = &self.actions[index].1;
        focus_ring(button.track_focus(focus), cx)
            .when(self.show_action, |button| button.opacity(1.))
    }

    pub fn show_action(&self) -> bool {
        self.show_action
    }
}

impl Keyboard {
    pub fn frame<'a>(&'a mut self, window: &'a Window, new_chat: usize) -> Frame<'a> {
        let in_list = self
            .rows
            .iter()
            .any(|(key, row)| !matches!(key, Key::Server | Key::NewChat) && row.focused(window));
        self.previous.extend(self.rows.drain(..));
        Frame {
            keys: self,
            window,
            in_list,
            new_chat,
        }
    }

    fn focused(&self, window: &Window) -> Option<usize> {
        self.rows.iter().position(|(_, row)| row.focused(window))
    }

    fn destination(&self, event: &KeyDownEvent, window: &Window) -> Option<&FocusHandle> {
        let position = self.focused(window)?;
        let row = &self.rows[position].1;
        let key = event.keystroke.key.as_str();
        let modified = event.keystroke.modifiers.modified();
        if let Some(index) = movement(key, position, self.rows.len(), modified) {
            return Some(&self.rows[index].1.primary);
        }
        let column = row.handles().position(|f| f.is_focused(window))?;
        row.handles()
            .nth(horizontal(key, column, row.visible, modified)?)
    }
}

impl Frame<'_> {
    pub fn entry(&mut self, key: Key, selected: bool, desk: &Desk, cx: &App) -> RowControls<'_> {
        let active = self.window.is_window_active()
            && !self.window.has_active_prompt()
            && desk.can_use_sidebar(cx);
        let hovered = self.keys.hovered.clone();
        let keys = self.row(key, selected, cx);
        keys.hover_tint &= active;
        let reveal = Reveal::for_row(
            active,
            hovered.as_ref() == Some(&keys.primary),
            keys.show_action(),
        );
        RowControls {
            keys,
            selected,
            reveal,
        }
    }

    pub fn row(&mut self, key: Key, selected: bool, cx: &App) -> &mut Controls {
        let mut row = self.keys.previous.remove(&key).unwrap_or_else(|| Controls {
            primary: cx.focus_handle(),
            actions: Vec::new(),
            visible: 0,
            show_action: false,
            hover_tint: false,
        });
        row.hover_tint = key.hover_tint(
            self.window.is_window_active() && !self.window.has_active_prompt(),
            selected,
        );
        let focused = row.focused(self.window);
        let stop = tab_stop(
            self.keys.rows.len(),
            self.new_chat,
            self.in_list,
            focused,
            selected,
        );
        if row.primary.tab_stop != stop {
            row.primary = row.primary.tab_stop(stop);
        }
        row.show_action = key.show_keyboard_actions(
            focused,
            self.window.last_input_was_keyboard(),
            row.show_action,
        );
        row.visible = 0;
        self.keys.rows.push((key, row));
        &mut self.keys.rows.last_mut().unwrap().1
    }

    pub fn finish(self, scroll: &ScrollHandle) {
        self.recover_removed_tab();
        if let Some(hovered) = &self.keys.hovered
            && self
                .keys
                .previous
                .values()
                .any(|row| &row.primary == hovered)
        {
            self.keys.hovered = None;
        }
        self.keys.previous.clear();
        for (_, row) in &mut self.keys.rows {
            row.actions.truncate(row.visible);
        }
        let focused = self
            .window
            .last_input_was_keyboard()
            .then(|| self.keys.focused(self.window))
            .flatten();
        if reveal(self.keys.last, focused)
            && let Some(index) = focused
        {
            scroll.scroll_to_item(index);
        }
        self.keys.last = focused;
    }

    fn recover_removed_tab(&self) {
        for (key, row) in &self.keys.previous {
            let Key::Tab(connection, workspace, _) = key else {
                continue;
            };
            let Some(from) = row.handles().find(|handle| handle.is_focused(self.window)) else {
                continue;
            };
            let parent = Key::Workspace(*connection, workspace.clone());
            let Some((_, target)) = self.keys.rows.iter().find(|(key, _)| *key == parent) else {
                return;
            };
            let from = from.clone();
            let to = target.primary.clone();
            self.window.on_next_frame(move |window, cx| {
                if from.is_focused(window) {
                    to.focus(window, cx);
                }
            });
            return;
        }
    }
}

fn horizontal(key: &str, column: usize, actions: usize, modified: bool) -> Option<usize> {
    if modified || column > actions {
        return None;
    }
    match key {
        "left" => Some(column.saturating_sub(1)),
        "right" if actions > 0 => Some((column + 1).min(actions)),
        _ => None,
    }
}

fn movement(key: &str, index: usize, len: usize, modified: bool) -> Option<usize> {
    if modified || index >= len {
        return None;
    }
    match key {
        "home" => Some(0),
        "end" => Some(len - 1),
        "up" => Some(index.saturating_sub(1)),
        "down" => Some((index + 1).min(len - 1)),
        _ => None,
    }
}

fn tab_stop(index: usize, new_chat: usize, in_list: bool, focused: bool, selected: bool) -> bool {
    index <= new_chat || if in_list { focused } else { selected }
}

fn reveal(previous: Option<usize>, next: Option<usize>) -> bool {
    next.is_some() && next != previous
}

impl Desk {
    pub(in crate::desk) fn can_use_sidebar(&self, cx: &App) -> bool {
        self.panels_available() && !cx.has_active_drag()
    }

    pub(in crate::desk) fn panels_available(&self) -> bool {
        self.visible && !self.modal_open() && self.context_menu.is_none()
    }

    pub(super) fn sidebar_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_use_sidebar(cx) || window.default_prevented() || window.has_active_dialog(cx) {
            return;
        }
        if event.keystroke.key == "escape" && !event.keystroke.modifiers.modified() {
            self.focus_current(window, cx);
        } else if let Some(handle) = self.sections.keyboard.borrow().destination(event, window) {
            handle.focus(window, cx);
        } else {
            return;
        }
        window.prevent_default();
        cx.stop_propagation();
    }
}

#[test]
fn moving_the_pointer_over_a_keyboard_focused_workspace_keeps_its_actions_until_blur() {
    let connection = super::groups::tests::connection();
    let workspace = Key::Workspace(connection, "ws".into());
    let keyboard = workspace.show_keyboard_actions(true, true, false);
    let hovered = workspace.show_keyboard_actions(true, false, keyboard);
    assert_eq!(Reveal::for_row(true, true, hovered), Reveal::Keyboard);
    assert_eq!(Reveal::for_row(false, true, hovered), Reveal::Idle);

    let blurred = workspace.show_keyboard_actions(false, false, hovered);
    assert_eq!(Reveal::for_row(true, true, blurred), Reveal::Pointer);
    assert!(!workspace.show_keyboard_actions(true, false, blurred));

    let tab = Key::Tab(connection, "ws".into(), "tab".into());
    assert!(!tab.show_keyboard_actions(true, false, keyboard));
}
