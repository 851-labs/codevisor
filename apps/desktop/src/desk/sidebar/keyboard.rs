use super::{Desk, Id};
use crate::controls::focus_ring;
use desktop_core::ConnectionId;
use desktop_ui::Activate;
use gpui::{
    App, Context, Div, FocusHandle, KeyDownEvent, ScrollHandle, Stateful, Window, prelude::*,
};
use gpui_component::WindowExt;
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
    CloudArchive(String),
    Workspace(ConnectionId, String),
    Tab(ConnectionId, String, String),
    More,
}

#[derive(Default)]
pub(super) struct Keyboard {
    rows: Vec<(Key, Controls)>,
    previous: HashMap<Key, Controls>,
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
    action: Option<FocusHandle>,
    action_available: bool,
    show_action: bool,
}

impl Controls {
    fn focused(&self, window: &Window) -> bool {
        self.primary.is_focused(window)
            || self.action.as_ref().is_some_and(|f| f.is_focused(window))
    }

    pub fn primary(&self, row: Stateful<Div>, cx: &App) -> Stateful<Div> {
        focus_ring(row.track_focus(&self.primary), cx)
    }

    pub fn action(&mut self, button: Stateful<Div>, cx: &App) -> Stateful<Div> {
        self.action_available = true;
        let focus = self.action.get_or_insert_with(|| cx.focus_handle());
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
        match key {
            "right" if !modified && row.action_available => row.action.as_ref(),
            "left" if !modified => Some(&row.primary),
            _ => {
                let index = movement(key, position, self.rows.len(), modified)?;
                Some(&self.rows[index].1.primary)
            }
        }
    }
}

impl Frame<'_> {
    pub fn row(&mut self, key: Key, selected: bool, cx: &App) -> &mut Controls {
        let mut row = self.keys.previous.remove(&key).unwrap_or_else(|| Controls {
            primary: cx.focus_handle(),
            action: None,
            action_available: false,
            show_action: false,
        });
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
        row.show_action = focused && self.window.last_input_was_keyboard();
        row.action_available = false;
        self.keys.rows.push((key, row));
        &mut self.keys.rows.last_mut().unwrap().1
    }

    pub fn finish(self, scroll: &ScrollHandle) {
        self.keys.previous.clear();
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
