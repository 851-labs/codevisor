//! Server-owned terminal panes. Dropping a pane detaches its socket and preserves
//! the shell. Use `will_delete` only when the workspace deletes the terminal.

mod accessibility;
mod clipboard;
mod colors;
mod control;
mod echo;
mod engine;
mod ime;
mod keyboard;
mod links;
mod mouse;
mod paint;
mod prompts;
mod protocol;
mod screen;
mod selection;
mod transport;
mod view;

use std::{sync::Arc, time::Duration};

use alacritty_terminal::term::TermMode;
use async_channel::Sender;
use desktop_core::Client;
use gpui::{App, Context, EventEmitter, FocusHandle, Focusable, Subscription, Task, Window};
use tokio::{sync::oneshot, task::JoinHandle};

use engine::{Command, Engine, Update};
use ime::Composition;
use keyboard::Keyboard;
use mouse::Pointer;
use paint::Geometry;
use protocol::Session;
use screen::{Snapshot, Viewport};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TerminalEvent {
    Title(String),
    Exited(i32),
}

pub struct TerminalPane {
    session: Session,
    worker: Option<Worker>,
    handle: FocusHandle,
    _subscriptions: Vec<Subscription>,
    screen: Option<Arc<Snapshot>>,
    geometry: Geometry,
    font_size: f32,
    viewport: Option<Viewport>,
    pointer: Pointer,
    keyboard: Keyboard,
    ime: Composition,
    status: Option<String>,
    exited: bool,
    read_only: bool,
    visible: bool,
    accessibility_active: bool,
    blink: Option<Task<()>>,
    cursor_on: bool,
    bell: bool,
    clipboard_prompt: Option<Task<()>>,
}

impl EventEmitter<TerminalEvent> for TerminalPane {}

impl Focusable for TerminalPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.handle.clone()
    }
}

impl TerminalPane {
    pub fn new(
        client: Client,
        terminal_key: String,
        cwd: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let session = Session::new(client, terminal_key, cwd);
        paint::register_fonts(cx);
        keyboard::register(cx);
        let handle = cx.focus_handle();
        let subscriptions = vec![
            cx.on_focus(&handle, window, Self::focus_changed),
            cx.on_blur(&handle, window, Self::focus_changed),
            cx.observe_window_activation(window, Self::focus_changed),
        ];
        Self {
            worker: Some(Worker::new(session.clone(), None, cx)),
            session,
            handle,
            _subscriptions: subscriptions,
            screen: None,
            geometry: Geometry::default(),
            font_size: paint::FONT_SIZE,
            viewport: None,
            pointer: Pointer::default(),
            keyboard: Keyboard::default(),
            ime: Composition::default(),
            status: None,
            exited: false,
            read_only: false,
            visible: true,
            accessibility_active: false,
            blink: None,
            cursor_on: true,
            bell: false,
            clipboard_prompt: None,
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.visible || !window.is_window_active() || window.has_active_prompt() {
            return;
        }
        if self.handle.is_focused(window) {
            if !self.exited {
                self.command(Command::Focus(true));
            }
        } else {
            self.handle.focus(window, cx);
        }
    }

    /// Pass tab or workspace visibility changes here when retaining a hidden pane.
    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if self.visible == visible {
            return;
        }
        if !visible {
            self.release_keys();
        }
        self.visible = visible;
        self.command(Command::Visible(visible));
        if !visible {
            self.blink = None;
            self.reset_interaction();
            self.clipboard_prompt = None;
            self.set_accessibility_active(false);
        }
        cx.notify();
    }

    pub fn clear(&self) {
        if self.writable() {
            self.command(Command::Clear);
        }
    }

    /// Reset the local emulator without clearing the server shell or disconnecting other clients.
    pub fn reset(&mut self, cx: &mut Context<Self>) {
        self.reset_interaction();
        self.clipboard_prompt = None;
        self.command(Command::Reset);
        cx.notify();
    }

    pub fn set_read_only(&mut self, read_only: bool, cx: &mut Context<Self>) {
        if self.read_only == read_only {
            return;
        }
        self.release_keys();
        self.read_only = read_only;
        self.reset_interaction();
        self.clipboard_prompt = None;
        self.command(Command::ReadOnly(read_only));
        cx.notify();
    }

    fn writable(&self) -> bool {
        self.visible && !self.read_only && !self.exited && self.worker.is_some()
    }

    pub fn reconnect(&self) {
        if !self.exited {
            self.command(Command::Reconnect);
        }
    }

    /// Queue the initial command before the first layout. Replay never triggers it.
    pub fn run_when_ready(&self, command: String) {
        self.command(Command::FirstInput(format!("{command}\r")));
    }

    pub fn detach(&mut self) {
        self.reset_interaction();
        self.worker = None;
        self.clipboard_prompt = None;
        self.blink = None;
    }

    /// Detach immediately and delete the server shell, even if the pane is released.
    pub fn will_delete(&mut self) -> JoinHandle<anyhow::Result<()>> {
        self.reset_interaction();
        self.blink = None;
        self.clipboard_prompt = None;
        let previous = self.worker.take().and_then(|mut worker| worker.job.take());
        let session = self.session.clone();
        desktop_core::spawn(async move {
            if let Some(job) = previous {
                job.abort();
                let _ = job.await;
            }
            session.delete().await
        })
    }

    pub fn restart(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let deletion = self.will_delete();
        self.screen = None;
        cx.emit(TerminalEvent::Title(String::new()));
        self.viewport = None;
        self.status = None;
        self.exited = false;
        self.read_only = false;
        self.accessibility_active = false;
        self.worker = Some(Worker::new(self.session.clone(), Some(deletion), cx));
        if !self.visible {
            self.command(Command::Visible(false));
        }
        self.focus(window, cx);
        cx.notify();
    }

    fn focus_changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let focused = self.focused(window);
        if focused {
            self.sync_modifiers(window);
        } else {
            self.release_keys();
        }
        if !self.exited {
            self.command(Command::Focus(focused));
        }
        if !focused {
            self.reset_interaction();
        }
        self.cursor_on = true;
        cx.notify();
    }

    fn focused(&self, window: &Window) -> bool {
        self.visible
            && self.handle.is_focused(window)
            && window.is_window_active()
            && !window.has_active_prompt()
    }

    fn reset_interaction(&mut self) {
        self.pointer = Pointer::default();
        self.keyboard = Keyboard::default();
        self.ime = Composition::default();
    }

    fn layout(&mut self, geometry: Geometry, viewport: Viewport) {
        self.geometry = geometry;
        if self.viewport == Some(viewport) {
            return;
        }
        self.viewport = Some(viewport);
        if let Some(start) = self.worker.as_mut().and_then(|w| w.start.take()) {
            let _ = start.send(viewport);
        } else {
            self.command(Command::Resize(viewport));
        }
    }

    fn mode(&self) -> TermMode {
        if !self.writable() {
            return TermMode::default();
        }
        self.screen
            .as_ref()
            .map_or_else(TermMode::default, |s| s.mode)
    }

    fn input(&self, data: impl Into<String>) {
        if self.writable() {
            self.command(Command::Input(data.into()));
        }
    }

    fn command(&self, command: Command) {
        if let Some(worker) = &self.worker {
            let _ = worker.commands.try_send(command);
        }
    }

    fn update(&mut self, update: Update, cx: &mut Context<Self>) {
        match update {
            Update::Screen(screen) => {
                if self
                    .screen
                    .as_ref()
                    .is_none_or(|s| s.cursor != screen.cursor)
                {
                    self.cursor_on = true;
                    self.blink = None;
                }
                self.screen = Some(screen);
            }
            Update::Copy(target, text) => clipboard::write(target, text, cx),
            Update::Clipboard(target, text) => {
                let weak = cx.weak_entity();
                cx.defer(move |cx| {
                    let _ = weak.update_in(cx, |pane, window, cx| {
                        if pane.writable() && pane.focused(window) {
                            clipboard::write(target, text, cx);
                        }
                    });
                });
            }
            Update::ClipboardRead(request) => {
                let weak = cx.weak_entity();
                cx.defer(move |cx| {
                    let _ = weak.update_in(cx, |pane, window, cx| {
                        pane.request_clipboard(request, window, cx)
                    });
                });
            }
            Update::Bell => self.bell = true,
            Update::Event(event) => {
                if let TerminalEvent::Exited(code) = event {
                    self.clipboard_prompt = None;
                    self.reset_interaction();
                    self.exited = true;
                    self.status = Some(format!("Process exited with code {code}"));
                }
                cx.emit(event);
            }
            Update::Status(status) => {
                self.clipboard_prompt = None;
                self.status = status;
            }
        }
        cx.notify();
    }

    fn blink(&mut self, active: bool, cx: &mut Context<Self>) {
        if !active {
            self.blink = None;
            self.cursor_on = true;
        } else if self.blink.is_none() {
            self.blink = Some(cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor()
                        .timer(Duration::from_millis(600))
                        .await;
                    if this
                        .update(cx, |pane, cx| {
                            pane.cursor_on = !pane.cursor_on;
                            cx.notify();
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            }));
        }
    }
}

struct Worker {
    commands: Sender<Command>,
    start: Option<oneshot::Sender<Viewport>>,
    job: Option<JoinHandle<()>>,
    _updates: Task<()>,
}

impl Worker {
    fn new(
        session: Session,
        deletion: Option<JoinHandle<anyhow::Result<()>>>,
        cx: &mut Context<TerminalPane>,
    ) -> Self {
        let (start, viewport) = oneshot::channel();
        let (commands, rx) = async_channel::unbounded();
        let (updates, responses) = async_channel::bounded(8);
        let job = desktop_core::spawn(async move {
            if let Some(deletion) = deletion
                && let Err(error) = deletion.await.map_err(anyhow::Error::from).and_then(|r| r)
            {
                let _ = updates.send(Update::Status(Some(error.to_string()))).await;
                return;
            }
            let Ok(viewport) = viewport.await else {
                return;
            };
            Engine::new(session, viewport, updates).run(rx).await;
        });
        let task = cx.spawn(async move |this, cx| {
            while let Ok(update) = responses.recv().await {
                if this.update(cx, |pane, cx| pane.update(update, cx)).is_err() {
                    break;
                }
            }
        });
        Self {
            commands,
            start: Some(start),
            job: Some(job),
            _updates: task,
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(job) = &self.job {
            job.abort();
        }
    }
}

#[cfg(test)]
mod tests;
