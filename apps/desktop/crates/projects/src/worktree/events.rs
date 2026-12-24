mod cursor;

use std::{sync::OnceLock, time::Duration};

use anyhow::{Result, anyhow, ensure};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use futures_util::{Stream, StreamExt as _};
use tokio::{
    sync::{mpsc, oneshot},
    task::yield_now,
    time::{sleep, timeout},
};

use super::{Job, PreparedWorktree, Setup, State, WorktreeLog};
use crate::LIVE_EVENTS;
use cursor::{Cursor, Event};

const SUBSCRIBE_WAIT: Duration = Duration::from_millis(300);
const FRAME_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_RESTARTS: usize = 3;
const FRAME_BATCH: usize = 16;
const SERVER_CHANGED: &str = "The worktree server changed. Reconnect to try again.";

pub(super) async fn follow(
    client: &Client,
    job: Job<'_>,
    on_log: impl FnMut(WorktreeLog) + Send,
) -> Result<PreparedWorktree> {
    let origin = OnceLock::new();
    let (tail, ready, mut rechecks) = Tail::new(job, &origin, on_log);
    let status = job.follow(|request| request.send(client, &origin), &mut rechecks);
    let events = tail.watch(|since| subscribe(client, since));
    drive(status, events, ready, sleep(SUBSCRIBE_WAIT)).await
}

async fn drive(
    status: impl Future<Output = Result<PreparedWorktree>>,
    events: impl Future<Output = Option<Result<PreparedWorktree>>>,
    ready: oneshot::Receiver<()>,
    deadline: impl Future<Output = ()>,
) -> Result<PreparedWorktree> {
    let checkout = async {
        tokio::select! {
            _ = ready => (),
            _ = deadline => (),
        }
        status.await
    };
    tokio::pin!(checkout);
    tokio::select! {
        biased;
        result = events => match result {
            Some(result) => result,
            None => checkout.await,
        },
        result = &mut checkout => result,
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Origin {
    connection: ConnectionId,
    server: String,
    instance: String,
}

impl Origin {
    fn new(client: &Client, machine: Machine) -> Option<Self> {
        Some(Self {
            connection: client.connection_id(),
            instance: client.machine_scope(&machine)?,
            server: machine.id,
        })
    }

    pub(super) fn validate(&self, client: &Client, setup: &Setup) -> Result<()> {
        ensure!(
            client.connection_id() == self.connection,
            "The connection changed."
        );
        if let State::Completed { worktree } = &setup.state {
            ensure!(
                worktree.server_id.as_deref() == Some(self.server.as_str()),
                "The server returned another machine's worktree."
            );
        }
        Ok(())
    }
}

enum Frame<B> {
    Data(B),
    Closed,
    Lost,
    Control,
}

enum Subscription<S> {
    Open(Origin, S),
    Unavailable,
    Changed,
}

async fn subscribe(
    client: &Client,
    since: Option<u64>,
) -> Subscription<impl Stream<Item = Frame<impl AsRef<[u8]>>> + Unpin> {
    let path = match since {
        Some(id) => format!("/v1/events/socket?since={id}&sync=1"),
        None => LIVE_EVENTS.to_owned(),
    };
    let Ok(socket) = client.socket(&path).await else {
        return Subscription::Unavailable;
    };
    let Ok(machine) = client.get::<Machine>("/v1/info").await else {
        return Subscription::Unavailable;
    };
    let Some(origin) = Origin::new(client, machine) else {
        return Subscription::Changed;
    };
    let frames = socket.map(|frame| match frame {
        Ok(frame) if frame.is_close() => Frame::Closed,
        Ok(frame) if frame.is_text() || frame.is_binary() => Frame::Data(frame.into_data()),
        Ok(_) => Frame::Control,
        Err(_) => Frame::Lost,
    });
    Subscription::Open(origin, frames)
}

struct Tail<'a, L> {
    job: Job<'a>,
    origin: &'a OnceLock<Origin>,
    opened: Option<oneshot::Sender<()>>,
    recheck: mpsc::Sender<()>,
    on_log: L,
    cursor: Cursor,
}

impl<'a, L: FnMut(WorktreeLog)> Tail<'a, L> {
    fn new(
        job: Job<'a>,
        origin: &'a OnceLock<Origin>,
        on_log: L,
    ) -> (Self, oneshot::Receiver<()>, mpsc::Receiver<()>) {
        let (recheck, rechecks) = mpsc::channel(1);
        let (opened, ready) = oneshot::channel();
        let tail = Self {
            job,
            origin,
            opened: Some(opened),
            recheck,
            on_log,
            cursor: Cursor::default(),
        };
        (tail, ready, rechecks)
    }

    async fn watch<F, S, B>(
        mut self,
        mut subscribe: impl FnMut(Option<u64>) -> F,
    ) -> Option<Result<PreparedWorktree>>
    where
        F: Future<Output = Subscription<S>>,
        S: Stream<Item = Frame<B>> + Unpin,
        B: AsRef<[u8]>,
    {
        for attempt in 0..=MAX_RESTARTS {
            if attempt > 0 {
                let _ = self.recheck.try_send(());
            }
            let (source, mut frames) = match subscribe(self.cursor.since()).await {
                Subscription::Open(source, frames) => (source, frames),
                Subscription::Unavailable => continue,
                Subscription::Changed => return Some(Err(anyhow!(SERVER_CHANGED))),
            };
            if self.origin.get_or_init(|| source.clone()) != &source {
                return Some(Err(anyhow!(SERVER_CHANGED)));
            }
            let mut batch = 0;
            loop {
                if batch == FRAME_BATCH {
                    yield_now().await;
                    batch = 0;
                }
                batch += 1;
                let data = match timeout(FRAME_TIMEOUT, frames.next()).await {
                    Ok(Some(Frame::Data(data))) => data,
                    Ok(Some(Frame::Control)) => continue,
                    Ok(Some(Frame::Closed)) => return None,
                    _ => break,
                };
                match self.cursor.decode(data.as_ref(), self.job, &source.server) {
                    Event::Ignore => continue,
                    Event::Reset => break,
                    Event::Ready => (),
                    Event::Log(log) => (self.on_log)(log),
                    Event::Finished(result) => return Some(result),
                }
                if let Some(opened) = self.opened.take() {
                    let _ = opened.send(());
                }
            }
            if self.opened.is_none() && self.cursor.since().is_none() {
                self.skipped();
            }
        }
        if self.cursor.since().is_some() {
            self.skipped();
        }
        None
    }

    fn skipped(&mut self) {
        (self.on_log)(WorktreeLog {
            stream: "stderr".into(),
            line: "… some output was skipped".into(),
        });
    }
}

#[cfg(test)]
mod tests;
