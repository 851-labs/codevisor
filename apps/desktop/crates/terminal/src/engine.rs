use std::{sync::Arc, time::Duration};

use alacritty_terminal::term::TermMode;
use anyhow::Result;
use async_channel::{Receiver, Sender};
use desktop_core::ServerError;
use tokio::time::{Instant, sleep_until};
use uuid::Uuid;

use crate::{
    TerminalEvent,
    protocol::{Created, Frame, Outbound, Outbox, Replay, Session},
    screen::{ClipboardReply, Effect, Local, Screen, Snapshot, Viewport},
    transport::{Heartbeat, Link, Received},
};

pub(super) struct ClipboardRequest {
    connection: u64,
    encode: ClipboardReply,
}

pub(super) enum Command {
    Resize(Viewport),
    Focus(bool),
    Visible(bool),
    Input(String),
    Mouse(String),
    Clear,
    Paste { text: String, bracketed: bool },
    ClipboardReply(ClipboardRequest, String),
    Local(Local),
    Reconnect,
    FirstInput(String),
}

pub(super) enum Update {
    Screen(Arc<Snapshot>),
    Event(TerminalEvent),
    Clipboard(String),
    ClipboardRead(ClipboardRequest),
    Bell,
    Status(Option<String>),
}

pub(super) struct Engine {
    session: Session,
    screen: Screen,
    updates: Sender<Update>,
    link: Link,
    outbox: Outbox,
    created: Option<Created>,
    replay: Replay,
    heartbeat: Heartbeat,
    connection: u64,
    failures: u32,
    focused: bool,
    first_input: Option<String>,
    dirty: bool,
    next_paint: Instant,
}

impl Engine {
    pub fn new(session: Session, viewport: Viewport, updates: Sender<Update>) -> Self {
        let link = Link::open(session.clone(), viewport.size, None, 0, Duration::ZERO);
        Self {
            session,
            screen: Screen::new(viewport),
            updates,
            link,
            outbox: Outbox::new(viewport.size),
            created: None,
            replay: Replay::default(),
            heartbeat: Heartbeat::new(),
            connection: 0,
            failures: 0,
            focused: false,
            first_input: None,
            dirty: true,
            next_paint: Instant::now(),
        }
    }

    pub async fn run(mut self, commands: Receiver<Command>) {
        loop {
            let sync = self.screen.sync_deadline().map(Instant::from_std);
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
                _ = sleep_until(self.next_paint), if self.dirty && !self.outbox.hidden => {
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
        self.update(Update::Screen(Arc::new(self.screen.snapshot())))
            .await;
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
            self.created.clone(),
            self.replay.last,
            delay,
        );
    }

    async fn failed(&mut self, error: anyhow::Error) {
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
        if let Some(frame) = self.outbox.prepare(send, self.link.connected()) {
            self.link.send(frame).await?;
        }
        Ok(())
    }

    async fn command(&mut self, command: Command) -> Result<()> {
        match command {
            Command::Resize(viewport) => {
                self.screen.resize(viewport);
                self.dirty = true;
                if self.outbox.size != viewport.size {
                    if self.outbox.hidden {
                        self.outbox.size = viewport.size;
                    } else {
                        self.send(Outbound::Resize(viewport.size)).await?;
                    }
                }
            }
            Command::Focus(focused) => {
                if focused {
                    self.send(Outbound::Focus).await?;
                }
                if self.focused != focused && self.screen.mode().contains(TermMode::FOCUS_IN_OUT) {
                    let sequence = if focused { "\x1b[I" } else { "\x1b[O" };
                    self.send(Outbound::Reply(sequence.into())).await?;
                }
                self.focused = focused;
            }
            Command::Visible(true) => {
                self.dirty = true;
                self.send(Outbound::Resize(self.outbox.size)).await?;
                if self.focused {
                    self.send(Outbound::Focus).await?;
                }
            }
            Command::Visible(false) => self.send(Outbound::Hide).await?,
            Command::Local(action) => {
                if let Some(text) = self.screen.local(action) {
                    self.update(Update::Clipboard(text)).await;
                }
                self.dirty = true;
            }
            Command::Reconnect => {
                self.failures = 0;
                self.reconnect(Duration::ZERO);
            }
            Command::FirstInput(data) => self.first_input = Some(data),
            Command::ClipboardReply(request, text) => {
                if self.focused
                    && !self.outbox.hidden
                    && self.link.connected()
                    && self.connection == request.connection
                {
                    self.send(Outbound::Reply((request.encode)(&text))).await?;
                }
            }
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
            Command::Paste { text, bracketed } => {
                self.screen.echo.clear();
                self.input(crate::ime::paste_data(&text, bracketed)).await?;
            }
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
                self.created = Some(created);
                self.link = Link::Connected(socket);
                self.heartbeat.ready();
                self.update(Update::Status(None)).await;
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
                if self.outbox.ready() {
                    self.send(Outbound::Focus).await?;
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
                self.output(&data, replayed, reset).await?;
                if !replayed && let Some(input) = self.first_input.take() {
                    self.send(Outbound::Input(input)).await?;
                }
            }
            Frame::Error { message } => self.update(Update::Status(Some(message))).await,
            Frame::Exit { seq, exit_code } => {
                self.replay.last = self.replay.last.max(seq);
                self.link = Link::Stopped;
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

    async fn effects(&mut self, effects: Vec<Effect>) -> Result<()> {
        let mut latest_title = None;
        for effect in effects {
            match effect {
                Effect::Reply(data) => self.send(Outbound::Reply(data)).await?,
                Effect::Title(title) => latest_title = Some(title),
                Effect::Clipboard(text) if self.focused && !self.outbox.hidden => {
                    self.update(Update::Clipboard(text)).await
                }
                Effect::ClipboardRead(format) if self.focused && !self.outbox.hidden => {
                    self.update(Update::ClipboardRead(ClipboardRequest {
                        connection: self.connection,
                        encode: format,
                    }))
                    .await;
                }
                Effect::Clipboard(_) | Effect::ClipboardRead(_) => {}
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
mod tests {
    use super::*;
    use crate::{colors::Theme, protocol::Size};
    use desktop_core::Client;
    use tokio_tungstenite::tungstenite::Message;

    fn setup() -> (Engine, Receiver<Update>) {
        let viewport = Viewport {
            size: Size { cols: 10, rows: 3 },
            cell_width: 7,
            cell_height: 16,
            theme: Theme {
                foreground: Default::default(),
                background: Default::default(),
            },
        };
        let (updates, events) = async_channel::bounded(8);
        // Feed decoded frames directly, without polling the network future.
        let client = Client::new("http://localhost", None).unwrap();
        let engine = Engine::new(
            Session::new(client, "terminal".into(), "/".into()),
            viewport,
            updates,
        );
        (engine, events)
    }

    #[tokio::test]
    async fn long_replay_preserves_split_utf8_and_publishes_only_the_final_title() {
        let (mut engine, events) = setup();
        let mut data = b"\x1b]2;previous\x07".to_vec();
        data.resize(65535, 0);
        data.extend_from_slice("界\x1b]2;current\x07".as_bytes());
        engine.output(&data, true, true).await.unwrap();
        assert_eq!(engine.screen.snapshot().cells[0].c, '界');
        assert!(
            matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "current")
        );
        assert!(events.is_empty());
    }

    #[tokio::test]
    async fn delivers_snapshot_title_and_exit_even_when_exit_shares_the_snapshot_sequence() {
        let (mut engine, events) = setup();
        for json in [
            r#"{"type":"ready","protocol":2,"seq":0}"#,
            r#"{"type":"output","data":"\u001b]2;build\u0007done","reset":true,"seq":9}"#,
            r#"{"type":"exit","seq":9,"exitCode":17}"#,
        ] {
            let frame = Frame::decode(Message::text(json)).unwrap();
            engine.receive(Received::Frame(frame)).await.unwrap();
        }
        assert!(
            matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "build")
        );
        let Ok(Update::Screen(screen)) = events.try_recv() else {
            panic!()
        };
        assert_eq!(
            screen.cells.iter().take(4).map(|c| c.c).collect::<String>(),
            "done"
        );
        assert!(matches!(
            events.try_recv(),
            Ok(Update::Event(TerminalEvent::Exited(17)))
        ));
        assert!(matches!(engine.link, Link::Stopped));
    }
}
