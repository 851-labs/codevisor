//! Machine and sandbox management for desktop Settings.

mod api;
mod catalog;
mod cloud;
mod controller;
mod editor;
mod fields;
mod forms;
mod machine;
mod operation;
mod poll;
mod sandbox;
mod setup;
mod ui;

pub use cloud::CloudSession;

use api::{Api, Data, LocalDetail};
use controller::{Confirmation, Write};
use desktop_core::Client;
use editor::Editor;
use gpui::{
    App, Context, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, ScrollHandle, Task,
    Window, prelude::*,
};
use machine::Invite;
use sandbox::Log;
use std::fmt;

/// The shell owns navigation and persistence of verified direct connections.
#[derive(Clone, PartialEq, Eq)]
pub enum MachineEvent {
    Close,
    Changed,
    /// Canonical server origin and the separately entered connection token.
    Connect(String, Option<String>),
    /// Workspace ID from a ready sandbox.
    OpenWorkspace(String),
    /// Codevisor server machine ID, never a provider's VM ID.
    Desktop(String),
}

impl fmt::Debug for MachineEvent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Close => f.write_str("Close"),
            Self::Changed => f.write_str("Changed"),
            Self::Connect(origin, _) => f
                .debug_tuple("Connect")
                .field(origin)
                .field(&"[redacted]")
                .finish(),
            Self::OpenWorkspace(id) => f.debug_tuple("OpenWorkspace").field(id).finish(),
            Self::Desktop(id) => f.debug_tuple("Desktop").field(id).finish(),
        }
    }
}

impl EventEmitter<MachineEvent> for MachinesPane {}

pub struct MachinesPane {
    api: Api,
    sandboxes: bool,
    focus: FocusHandle,
    scroll: ScrollHandle,
    page: Page,
    data: Data,
    loaded: bool,
    detail: LocalDetail,
    lan: Option<Lan>,
    confirmation: Option<Confirmation>,
    write: Option<Write>,
    read: Option<Task<()>>,
    polling: Option<Task<()>>,
    expiry: Option<Task<()>>,
    error: Option<String>,
    message: Option<String>,
}

enum Page {
    Main,
    Machine(String),
    Roles,
    Vendors,
    Editor(Box<Editor>),
    Invite(Invite),
    Sandbox {
        id: String,
        expanded: bool,
        log: Option<Log>,
    },
}

struct Lan {
    enabled: bool,
    denied: bool,
}

impl MachinesPane {
    /// Construct with 'false' for Machines or 'true' for Sandboxes.
    pub fn new(
        client: Client,
        sandboxes: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pane = Self {
            api: Api {
                server: client,
                cloud: None,
            },
            sandboxes,
            focus: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            page: Page::Main,
            data: Data::default(),
            loaded: false,
            detail: LocalDetail::default(),
            lan: None,
            confirmation: None,
            write: None,
            read: None,
            polling: None,
            expiry: None,
            error: None,
            message: None,
        };
        cx.observe_window_activation(window, |pane, window, cx| {
            pane.update_polling(window.is_window_active(), cx);
            if window.is_window_active() && pane.read.is_none() {
                pane.refresh(cx);
            }
        })
        .detach();
        pane.update_polling(window.is_window_active(), cx);
        pane.refresh(cx);
        pane
    }

    /// Set the signed-in Cloud session to enable account-only operations.
    /// Changing accounts clears any open credentials, dialogs and pending work.
    pub fn set_cloud_session(&mut self, session: Option<CloudSession>, cx: &mut Context<Self>) {
        self.api.cloud = session;
        self.write = None;
        self.data = Data::default();
        self.loaded = false;
        self.show(Page::Main, cx);
        self.refresh(cx);
    }

    fn show(&mut self, page: Page, cx: &mut Context<Self>) {
        self.read = None;
        self.expiry = None;
        self.confirmation = None;
        self.detail = LocalDetail::default();
        self.message = None;
        self.error = None;
        self.scroll = ScrollHandle::new();
        self.page = page;
        cx.notify();
    }

    fn back(&mut self, cx: &mut Context<Self>) {
        if self.write.is_some() {
            self.finish_editing(cx);
            return;
        }
        if self.confirmation.take().is_some() {
            self.error = None;
            cx.notify();
            return;
        }
        if let Page::Editor(editor) = &mut self.page {
            if editor.guide {
                editor.guide = false;
                self.message = None;
                cx.notify();
                return;
            }
            if editor.editing_profile() && editor.dirty() {
                self.finish_editing(cx);
                return;
            }
        }
        if matches!(self.page, Page::Main) {
            self.polling = None;
            self.read = None;
            cx.emit(MachineEvent::Close);
            return;
        }
        self.home(cx);
    }

    fn home(&mut self, cx: &mut Context<Self>) {
        self.show(Page::Main, cx);
        self.refresh(cx);
    }

    fn key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        if key.key == "escape" || (key.key == "[" && key.modifiers.secondary(cx)) {
            self.back(cx);
        } else if key.modifiers.secondary(cx) && key.key == "r" {
            self.refresh(cx);
        } else if key.modifiers.secondary(cx) && key.key == "enter" && self.confirmation.is_none() {
            self.submit(cx);
        } else {
            return;
        }
        cx.stop_propagation();
    }
}

impl Focusable for MachinesPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for MachinesPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Page::Editor(editor) = &mut self.page {
            editor.mount(window, cx);
        }
        ui::View { pane: self, cx }.render()
    }
}

#[cfg(test)]
mod tests;
