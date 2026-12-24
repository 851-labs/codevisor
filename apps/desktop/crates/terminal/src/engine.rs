use std::{sync::Arc, time::Duration};

use alacritty_terminal::term::{ClipboardType, TermMode};
use anyhow::Result;
use async_channel::{Receiver, Sender};
use desktop_core::ServerError;
use tokio::time::{Instant, sleep_until};
use uuid::Uuid;

use crate::{
    TerminalEvent,
    protocol::{Changed, Frame, Outbound, Outbox, Replay, Session},
    screen::{ClipboardReply, Effect, Local, Screen, Snapshot, Viewport},
    settings::Settings,
    transport::{Heartbeat, Link, Received},
};

pub(super) struct ClipboardRequest {
    pub target: ClipboardType,
    connection: u64,
    encode: ClipboardReply,
}

pub(super) enum Command {
    Configure(Arc<Settings>),
    Resize(Viewport),
    Focus(bool),
    Accessibility(bool),
    Visible(bool),
    Input(String),
    KeyReport(String),
    Mouse(String),
    Clear,
    Reset,
    ReadOnly(bool),
    Copy(ClipboardType),
    CopyOnSelect(ClipboardType),
    Paste { text: String, confirmed: bool },
    ClipboardReply(ClipboardRequest, String),
    Local(Local),
    Reconnect,
    FirstInput(String),
}

impl Command {
    fn available_after_exit(&self) -> bool {
        matches!(
            self,
            Self::Configure(_)
                | Self::Resize(_)
                | Self::Accessibility(_)
                | Self::Visible(_)
                | Self::Copy(_)
                | Self::CopyOnSelect(_)
                | Self::Local(_)
                | Self::Reset
        )
    }
}

pub(super) enum Update {
    Screen(Arc<Snapshot>),
    Event(TerminalEvent),
    Copy(ClipboardType, String),
    Clipboard(ClipboardType, String),
    ClipboardRead(ClipboardRequest),
    Bell,
    Status(Option<String>),
    Changed(Changed),
}

pub(super) struct Engine {
    session: Session,
    screen: Screen,
    updates: Sender<Update>,
    link: Link,
    outbox: Outbox,
    replay: Replay,
    history: Vec<u8>,
    heartbeat: Heartbeat,
    connection: u64,
    failures: u32,
    exited: bool,
    focused: bool,
    read_only: bool,
    first_input: Option<String>,
    dirty: bool,
    next_paint: Instant,
}

impl Engine {
    pub fn new(session: Session, viewport: Viewport, updates: Sender<Update>) -> Self {
        let link = Link::open(session.clone(), viewport.size, 0, Duration::ZERO);
        Self {
            read_only: session.output_only(),
            session,
            screen: Screen::new(viewport),
            updates,
            link,
            outbox: Outbox::new(viewport.size),
            replay: Replay::default(),
            history: Vec::new(),
            heartbeat: Heartbeat::new(),
            connection: 0,
            failures: 0,
            exited: false,
            focused: false,
            first_input: None,
            dirty: true,
            next_paint: Instant::now(),
        }
    }

    pub async fn run(mut self, commands: Receiver<Command>) {
        for _ in 0..commands.len() {
            if let Ok(command) = commands.try_recv()
                && let Err(error) = self.command(command).await
            {
                self.failed(error).await;
            }
        }
        loop {
            let sync = self.screen.sync_deadline().map(Instant::from_std);
            let paint = if self.dirty {
                Some(self.next_paint)
            } else {
                self.screen.accessibility_deadline().map(Instant::from_std)
            };
            let echo = self.screen.echo.deadline(Instant::now());
            let result = tokio::select! {
                command = commands.recv() => match command {
                    Ok(command) => self.command(command).await,
                    Err(_) => break,
                },
                result = self.link.receive() => match result {
                    Ok(received) => self.receive(received).await,
                    Err(error) => Err(error),
                },
                _ = sleep_until(self.heartbeat.next), if self.link.connected() && self.outbox.v2() => {
                    match self.heartbeat.ping() {
                        Ok(frame) => self.link.send(frame).await,
                        Err(error) => Err(error),
                    }
                }
                _ = sleep_until(sync.unwrap_or(self.next_paint)), if sync.is_some() => {
                    let effects = self.screen.finish_sync();
                    self.dirty = true;
                    self.effects(effects).await
                }
                _ = sleep_until(echo.unwrap_or(self.next_paint)), if echo.is_some() => {
                    self.screen.echo.tick(Instant::now());
                    self.dirty = true;
                    Ok(())
                }
                _ = sleep_until(paint.unwrap_or(self.next_paint)), if paint.is_some() && !self.outbox.hidden => {
                    self.paint().await;
                    Ok(())
                }
            };
            if let Err(error) = result {
                self.failed(error).await;
            }
        }
    }

    async fn paint(&mut self) {
        let snapshot = self.screen.snapshot();
        self.update(Update::Screen(Arc::new(snapshot))).await;
        self.dirty = false;
        self.next_paint = Instant::now() + Duration::from_millis(8);
    }

    async fn update(&mut self, update: Update) {
        let _ = self.updates.send(update).await;
    }

    fn reconnect(&mut self, delay: Duration) {
        self.screen.echo.clear();
        self.dirty = true;
        self.link = Link::open(
            self.session.clone(),
            self.outbox.size,
            self.replay.last,
            delay,
        );
    }

    async fn failed(&mut self, error: anyhow::Error) {
        if let Some(change) = error.downcast_ref::<Changed>() {
            self.link = Link::Stopped;
            self.outbox = Outbox::new(self.outbox.size);
            self.screen.echo.clear();
            self.history.clear();
            self.first_input = None;
            self.read_only = true;
            self.exited = true;
            self.update(Update::Changed(change.clone())).await;
            return;
        }
        if error
            .downcast_ref::<ServerError>()
            .is_some_and(|e| e.status.is_client_error() && e.status.as_u16() != 429)
        {
            self.link = Link::Stopped;
            self.update(Update::Status(Some(error.to_string()))).await;
            return;
        }
        self.failures = (self.failures + 1).min(5);
        let jitter = u64::from(Uuid::new_v4().as_bytes()[0]);
        let delay = (250 << self.failures).min(5000) + jitter;
        self.reconnect(Duration::from_millis(delay));
        self.update(Update::Status(Some(format!("{error} · Reconnecting…"))))
            .await;
    }

    async fn send(&mut self, send: Outbound) -> Result<()> {
        if self.session.output_only() {
            return Ok(());
        }
        if self.read_only
            && matches!(
                send,
                Outbound::Input(_) | Outbound::Reply(_) | Outbound::Clear
            )
        {
            return Ok(());
        }
        if let Some(frame) = self.outbox.prepare(send, self.link.connected()) {
            self.link.send(frame).await?;
        }
        Ok(())
    }

    async fn command(&mut self, command: Command) -> Result<()> {
        if self.exited && !command.available_after_exit() {
            return Ok(());
        }
        match command {
            Command::Configure(settings) => {
                self.screen.configure(settings);
                self.dirty = true;
            }
            Command::Resize(viewport) => {
                let appearance = self.screen.resize(viewport);
                self.dirty = true;
                if self.outbox.size != viewport.size {
                    if self.outbox.hidden {
                        self.outbox.size = viewport.size;
                    } else {
                        self.send(Outbound::Resize(viewport.size)).await?;
                    }
                }
                if let Some(report) = appearance {
                    self.send(Outbound::Reply(report)).await?;
                }
            }
            Command::Focus(focused) => self.focus(focused).await?,
            Command::Accessibility(active) => {
                self.screen.set_accessible(active);
                self.dirty = true;
            }
            Command::KeyReport(data) => self.send(Outbound::Reply(data)).await?,
            Command::ReadOnly(read_only) => {
                self.read_only = read_only || self.session.output_only();
                self.screen.echo.clear();
                self.dirty = true;
            }
            Command::Reset => {
                self.history = Vec::new();
                self.screen.reset();
                self.dirty = true;
            }
            Command::Visible(true) => {
                self.dirty = true;
                self.send(Outbound::Resize(self.outbox.size)).await?;
            }
            Command::Visible(false) => {
                let blur = self.focus(false).await;
                let hide = self.send(Outbound::Hide).await;
                blur.and(hide)?;
            }
            Command::Copy(target) | Command::CopyOnSelect(target) => {
                let explicit = matches!(command, Command::Copy(_));
                if let Some(text) = self.screen.copy(explicit) {
                    self.dirty |= explicit;
                    self.update(Update::Copy(target, text)).await;
                }
            }
            Command::Local(action) => {
                self.screen.local(action);
                self.dirty = true;
            }
            Command::Reconnect => {
                self.failures = 0;
                self.reconnect(Duration::ZERO);
            }
            Command::FirstInput(data) if self.session.owned() && !self.read_only => {
                self.first_input = Some(data)
            }
            Command::FirstInput(_) => {}
            Command::ClipboardReply(request, text) => {
                if self.allows_clipboard()
                    && self.link.connected()
                    && self.connection == request.connection
                {
                    self.send(Outbound::Reply((request.encode)(&text))).await?;
                }
            }
            Command::Clear | Command::Mouse(_) | Command::Input(_) | Command::Paste { .. }
                if self.read_only || self.outbox.hidden => {}
            Command::Clear => self.send(Outbound::Clear).await?,
            Command::Mouse(data) => self.send(Outbound::Input(data)).await?,
            Command::Input(data) => {
                if self.link.connected() && !self.screen.mode().contains(TermMode::ALT_SCREEN) {
                    self.screen
                        .echo
                        .typed(&data, self.heartbeat.latency.0, Instant::now());
                }
                self.input(data).await?;
            }
            Command::Paste { text, confirmed } => {
                let bracketed = self.screen.mode().contains(TermMode::BRACKETED_PASTE);
                if !confirmed && crate::clipboard::needs_confirmation(&text, bracketed) {
                    return Ok(());
                }
                self.screen.echo.clear();
                self.input(crate::clipboard::paste_data(&text, bracketed))
                    .await?;
            }
        }
        Ok(())
    }

    async fn focus(&mut self, focused: bool) -> Result<()> {
        if self.outbox.hidden {
            return Ok(());
        }
        let changed = self.focused != focused;
        self.focused = focused;
        if focused {
            self.send(Outbound::Focus).await?;
        }
        if changed && self.screen.mode().contains(TermMode::FOCUS_IN_OUT) {
            let sequence = if focused { "\x1b[I" } else { "\x1b[O" };
            self.send(Outbound::Reply(sequence.into())).await?;
        }
        Ok(())
    }

    async fn input(&mut self, data: String) -> Result<()> {
        self.screen.local(Local::Follow);
        self.dirty = true;
        self.send(Outbound::Input(data)).await
    }

    async fn receive(&mut self, received: Received) -> Result<()> {
        let frame = match received {
            Received::Opened(created, socket) => {
                self.connection += 1;
                self.replay.live = created.next_output_seq;
                self.link = Link::Connected(socket);
                self.heartbeat.ready();
                self.update(Update::Status(None)).await;
                if self.session.output_only() {
                    return Ok(());
                }
                for message in self.outbox.attached() {
                    self.link.send(message).await?;
                }
                return Ok(());
            }
            Received::Frame(frame) => frame,
        };
        self.failures = 0;
        match frame {
            Frame::Ready => {
                self.heartbeat.ready();
                if let Some(visibility) = self.outbox.ready() {
                    self.send(visibility).await?;
                }
            }
            Frame::Pong { t } => self.heartbeat.pong(t),
            Frame::Ack { client_seq } => self.outbox.acknowledge(client_seq),
            Frame::Size(size) => self.outbox.server_resized(size),
            Frame::Output { seq, data, reset } => {
                self.outbox.legacy_if_unknown();
                let Some(replayed) = self.replay.accept(seq, reset) else {
                    return Ok(());
                };
                if reset {
                    self.history = Vec::new();
                } else if replayed {
                    return self.buffer_history(&data).await;
                } else {
                    self.flush_history().await?;
                }
                self.output(&data, replayed, reset).await?;
                if !replayed && let Some(input) = self.first_input.take() {
                    self.send(Outbound::Input(input)).await?;
                }
            }
            Frame::Error { message } => {
                self.flush_history().await?;
                self.update(Update::Status(Some(message))).await;
            }
            Frame::Exit { seq, exit_code } => {
                self.flush_history().await?;
                self.replay.last = self.replay.last.max(seq);
                self.link = Link::Stopped;
                self.exited = true;
                self.first_input = None;
                let code = exit_code.unwrap_or_default();
                self.screen.echo.clear();
                let effects = self.screen.finish_sync();
                self.effects(effects).await?;
                self.paint().await;
                self.update(Update::Event(TerminalEvent::Exited(code)))
                    .await;
            }
        }
        Ok(())
    }

    async fn buffer_history(&mut self, bytes: &[u8]) -> Result<()> {
        const MAX_HISTORY_BYTES: usize = 4 * 1024 * 1024;
        let complete = self.replay.last >= self.replay.live.saturating_sub(1);
        if self.history.len() + bytes.len() > MAX_HISTORY_BYTES {
            self.flush_history().await?;
        }
        if bytes.len() > MAX_HISTORY_BYTES || (complete && self.history.is_empty()) {
            return self.output(bytes, true, false).await;
        }
        self.history.extend_from_slice(bytes);
        if complete {
            self.flush_history().await?;
        }
        Ok(())
    }

    async fn flush_history(&mut self) -> Result<()> {
        if self.history.is_empty() {
            return Ok(());
        }
        let history = std::mem::take(&mut self.history);
        self.output(&history, true, false).await
    }

    async fn output(&mut self, data: &[u8], replayed: bool, reset: bool) -> Result<()> {
        const CHUNK_BYTES: usize = 64 * 1024;
        let (first, rest) = data.split_at(data.len().min(CHUNK_BYTES));
        let mut effects = self.screen.write(first, replayed, reset);
        for chunk in rest.chunks(CHUNK_BYTES) {
            tokio::task::yield_now().await;
            effects.extend(self.screen.write(chunk, replayed, false));
        }
        self.dirty = true;
        self.effects(effects).await
    }

    fn allows_clipboard(&self) -> bool {
        self.session.owned()
            && !self.exited
            && self.focused
            && !self.outbox.hidden
            && !self.read_only
    }

    async fn effects(&mut self, effects: Vec<Effect>) -> Result<()> {
        let mut latest_title = None;
        for effect in effects {
            match effect {
                Effect::Reply(data) => self.send(Outbound::Reply(data)).await?,
                Effect::Title(title) => latest_title = Some(title),
                Effect::Clipboard(target, text) if self.allows_clipboard() => {
                    self.update(Update::Clipboard(target, text)).await
                }
                Effect::ClipboardRead(target, format) if self.allows_clipboard() => {
                    self.update(Update::ClipboardRead(ClipboardRequest {
                        target,
                        connection: self.connection,
                        encode: format,
                    }))
                    .await;
                }
                Effect::Clipboard(..) | Effect::ClipboardRead(..) => {}
                Effect::Bell => self.update(Update::Bell).await,
            }
        }
        if let Some(title) = latest_title {
            self.update(Update::Event(TerminalEvent::Title(title)))
                .await;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
