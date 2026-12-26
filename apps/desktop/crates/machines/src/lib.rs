mod api;
mod archives;
mod catalog;
mod chat;
mod cloud;
mod controller;
mod diagnostics;
mod editor;
mod enrollment;
mod fields;
mod forms;
mod groups;
mod hosts;
mod invite;
mod machine;
mod network;
mod operation;
mod poll;
mod profile_password;
mod remote;
mod removal;
mod reservation;
mod runner;
mod sandbox;
mod sandbox_api;
mod setup;
mod ui;

pub use archives::CloudArchive;
pub use chat::{ChatAvailability, ChatMachine, ChatMachines, SandboxProfile};
pub use cloud::CloudSession;
pub use groups::{
    SandboxGroup, SandboxGroups, SandboxPower, SandboxSuspension, WorkspaceGuest, WorkspaceResume,
    WorkspaceSandbox, WorkspaceWake,
};
pub use hosts::SandboxHost;
pub use remote::{MachineRequest, RemoteAccess, RemoteDestination};
pub use reservation::{ReadySandbox, SandboxRequest, SandboxReservation};
pub use runner::{PausedRunner, RunnerLocation, RunnerRecovery, RunnerTarget};

use api::{Api, Data, LocalDetail};
use controller::{Confirmation, Write};
use desktop_core::Client;
use editor::Editor;
use gpui::{
    App, Context, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, ScrollHandle, Task,
    Window, prelude::*,
};
use invite::Invite;
use sandbox::Log;
use std::fmt;

#[derive(Clone, PartialEq, Eq)]
pub enum MachineEvent {
    Back,
    Forward,
    Close,
    Changed,
    DirectPathsChanged(bool),
    Connect(String, Option<String>),
    OpenWorkspace(String),
    Desktop(String),
}

impl fmt::Debug for MachineEvent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Back => f.write_str("Back"),
            Self::Forward => f.write_str("Forward"),
            Self::Close => f.write_str("Close"),
            Self::Changed => f.write_str("Changed"),
            Self::DirectPathsChanged(enabled) => {
                f.debug_tuple("DirectPathsChanged").field(enabled).finish()
            }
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
    primary: Client,
    api: Api,
    history: Option<(bool, bool)>,
    sandboxes: bool,
    focus: FocusHandle,
    cancel_focus: FocusHandle,
    focus_pending: bool,
    scroll: ScrollHandle,
    page: Page,
    data: Data,
    loaded: bool,
    open_current: bool,
    open_archive: Option<CloudArchive>,
    detail: LocalDetail,
    network: desktop_ui::LocalNetwork,
    network_status: network::ServerStatus,
    remote: Option<RemoteAccess>,
    confirmation: Option<Confirmation>,
    write: Option<Write>,
    read: Option<Task<()>>,
    polling: Option<Task<()>>,
    ticker: Option<Task<()>>,
    read_error: Option<String>,
    error: Option<String>,
    message: Option<String>,
}

enum Page {
    Main,
    KeyReview(String),
    Machine(String),
    Roles,
    Vendors,
    Editor(Box<Editor>),
    Invite(Invite),
    Added(machine::Added),
    Sandbox {
        id: String,
        expanded: bool,
        log: Option<Log>,
    },
}

impl MachinesPane {
    pub fn new(
        client: Client,
        sandboxes: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pane = Self {
            primary: client.clone(),
            api: Api::new(client),
            history: None,
            sandboxes,
            focus: cx.focus_handle(),
            cancel_focus: cx.focus_handle(),
            focus_pending: false,
            scroll: ScrollHandle::new(),
            page: Page::Main,
            data: Data::default(),
            loaded: false,
            open_current: false,
            open_archive: None,
            detail: LocalDetail::default(),
            network: Default::default(),
            network_status: Default::default(),
            remote: None,
            confirmation: None,
            write: None,
            read: None,
            polling: None,
            ticker: None,
            read_error: None,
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

    pub fn with_history(mut self, back: bool, forward: bool) -> Self {
        self.history = Some((back, forward));
        self
    }

    pub fn set_cloud_session(&mut self, session: Option<CloudSession>, cx: &mut Context<Self>) {
        if let (Some(current), Some(next)) = (&self.api.cloud, &session)
            && current.same_login(next)
        {
            return;
        }
        if self.api.cloud.is_some() || session.is_none() {
            self.remote = None;
        }
        self.api.cloud = session;
        self.write = None;
        self.data = Data::default();
        self.loaded = false;
        if matches!(self.page, Page::KeyReview(_)) {
            cx.notify();
            return;
        }
        self.show(Page::Main, cx);
        self.refresh(cx);
    }

    fn show(&mut self, page: Page, cx: &mut Context<Self>) {
        self.read = None;
        self.ticker = None;
        self.confirmation = None;
        self.detail = LocalDetail::default();
        self.message = None;
        self.error = None;
        self.read_error = None;
        self.scroll = ScrollHandle::new();
        self.focus_pending = true;
        self.open_current = false;
        self.open_archive = None;
        self.page = page;
        cx.notify();
    }

    pub fn editing(&self) -> bool {
        self.write.is_some() || self.confirmation.is_some() || matches!(self.page, Page::Editor(_))
    }

    pub fn back(&mut self, cx: &mut Context<Self>) {
        if let Some(work) = &self.write {
            if let Some(message) = work.stop_message() {
                self.write = None;
                self.home(cx);
                self.message = Some(message.into());
            } else {
                self.finish_editing(cx);
            }
            return;
        }
        if self.confirmation.take().is_some() {
            self.focus_pending = true;
            self.scroll = ScrollHandle::new();
            self.error = None;
            self.resume_profile_options(false, cx);
            cx.notify();
            return;
        }
        if let Page::Editor(editor) = &mut self.page {
            if editor.guide {
                editor.guide = false;
                self.focus_pending = true;
                self.scroll = ScrollHandle::new();
                self.message = None;
                cx.notify();
                return;
            }
            if editor.editing_profile() && editor.dirty() {
                self.finish_editing(cx);
                return;
            }
        }
        if matches!(self.page, Page::Main | Page::KeyReview(_)) {
            self.polling = None;
            self.read = None;
            cx.emit(if self.history.is_some() {
                MachineEvent::Back
            } else {
                MachineEvent::Close
            });
            return;
        }
        self.home(cx);
    }

    fn home(&mut self, cx: &mut Context<Self>) {
        self.show(Page::Main, cx);
        self.refresh(cx);
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        let command = key.modifiers.secondary(cx);
        let submit = !key.modifiers.modified() && self.focus.is_focused(window);
        match key.key.as_str() {
            "escape" => self.back(cx),
            "[" if command => self.back(cx),
            "r" if command && self.read.is_none() => self.refresh(cx),
            "c" if command && matches!(self.page, Page::Invite(_)) => self.copy_invite(cx),
            "s" if command && matches!(self.page, Page::Editor(_)) && !event.is_held => {
                self.submit(cx)
            }
            "enter"
                if (command || submit)
                    && matches!(self.page, Page::Editor(_))
                    && self.confirmation.is_none()
                    && !event.is_held =>
            {
                self.submit(cx)
            }
            _ => return,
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
        if std::mem::take(&mut self.focus_pending) {
            let handle = match &self.page {
                _ if self.confirmation.is_some() => Some(self.cancel_focus.clone()),
                Page::Editor(editor) if !editor.guide && self.write.is_none() => {
                    editor.initial_focus(cx)
                }
                _ => None,
            };
            window.focus(handle.as_ref().unwrap_or(&self.focus), cx);
        }
        ui::View { pane: self, cx }.render()
    }
}

#[cfg(test)]
mod tests;
