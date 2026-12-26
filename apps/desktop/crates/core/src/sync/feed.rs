use super::{IdentityMismatch, Update, events::Events};
use crate::client::identity::Identity;
use crate::{
    Client, Socket, UpdatePause,
    navigation::{Machine, Navigation},
};
use anyhow::{Context, Result, bail};
use futures_util::{
    FutureExt, Stream, StreamExt,
    future::{Fuse, FusedFuture},
};
use serde_json::Value;
use std::time::Duration;
use tokio::{
    sync::{mpsc, watch},
    time::{sleep, timeout},
};
use tokio_tungstenite::tungstenite::{self, Message};

const RETRY_DELAY: Duration = Duration::from_secs(3);
const FRAME_TIMEOUT: Duration = Duration::from_secs(60);
type Frame = Result<Message, tungstenite::Error>;

pub struct Feed {
    pub updates: mpsc::Receiver<Update>,
    pub reload: mpsc::Sender<()>,
}

pub fn subscribe(client: Client, expected: &Machine) -> Feed {
    let (tx, updates) = mpsc::channel(32);
    let (reload, reloads) = mpsc::channel(1);
    let identity = client.identity_for(expected);
    crate::spawn(run(client, identity, tx, reloads));
    Feed { updates, reload }
}

pub async fn verify_machine(client: Client, expected: &Machine) -> Result<()> {
    client
        .identity_for(expected)
        .context(IdentityMismatch)?
        .verify(&client)
        .await?;
    Ok(())
}

pub async fn verified_navigation(client: Client, expected: &Machine) -> Result<Navigation> {
    let identity = client.identity_for(expected).context(IdentityMismatch)?;
    let nav = read_navigation(&client, &identity).await?;
    identity.verify(&client).await?;
    Ok(nav)
}

impl Identity {
    async fn verify(&self, source: &impl Source) -> Result<Machine> {
        self.decode(source.info().await?)
    }
}

async fn run(
    source: impl Source,
    expected: Option<Identity>,
    tx: mpsc::Sender<Update>,
    mut reloads: mpsc::Receiver<()>,
) {
    let Some(expected) = expected else {
        return reject(tx, reloads).await;
    };
    loop {
        let result = tokio::select! {
            biased;
            _ = tx.closed() => return,
            result = follow(&source, &expected, &tx) => result,
            command = reloads.recv() => {
                if command.is_none() {
                    return;
                }
                continue;
            }
        };
        let Err(error) = result else { return };
        if error.is::<IdentityMismatch>() {
            return reject(tx, reloads).await;
        }
        if tx
            .send(Update::Offline(format!("{error:#}")))
            .await
            .is_err()
        {
            return;
        }
        tokio::select! {
            _ = tx.closed() => return,
            _ = sleep(RETRY_DELAY) => (),
            command = reloads.recv() => if command.is_none() { return; },
        }
    }
}

async fn reject(tx: mpsc::Sender<Update>, reloads: mpsc::Receiver<()>) {
    drop(reloads);
    let _ = tx.send(Update::IdentityMismatch).await;
}

async fn follow(
    source: &impl Source,
    expected: &Identity,
    tx: &mpsc::Sender<Update>,
) -> Result<()> {
    let (cursor, refresh_pause) = publish_snapshot(source, expected, tx).await?;
    let mut socket = source.events(cursor).await?;
    expected.verify(source).await?;

    let mut events = Events::new(&expected.id, cursor);
    let pauses = source.pauses().clone();
    let mut features = std::pin::pin!(Fuse::terminated());
    let mut retry = std::pin::pin!(if refresh_pause {
        retry_pause(source, expected).fuse()
    } else {
        Fuse::terminated()
    });
    loop {
        let update = tokio::select! {
            biased;
            _ = events.mcp_due() => events.take_mcp(),
            machine = &mut features => {
                let machine = machine?;
                (!events.features_changed).then_some(Update::Machine(machine))
            }
            frame = timeout(FRAME_TIMEOUT, next_frame(&mut socket)) => {
                let message = frame??;
                events.decode(&message.into_data())?
            }
            pause = &mut retry => {
                pause?.publish(&pauses);
                continue;
            }
        };
        if events.features_changed && features.is_terminated() {
            events.features_changed = false;
            if !expected.is_runner() {
                features.set(refresh_machine(source, expected).fuse());
            }
        }
        if let Some(pause) = events.pause.take()
            && !expected.is_runner()
        {
            retry.set(Fuse::terminated());
            pause.publish(&pauses);
        }
        if let Some(mut update) = update {
            if expected.is_runner()
                && matches!(
                    update,
                    Update::HarnessNotice(_) | Update::ArchiveRestoreIncomplete { .. }
                )
            {
                continue;
            }
            if expected.is_runner()
                && let Update::Delta(delta) = &mut update
            {
                delta.changes.validate_runner(&expected.id)?;
                delta.complete = true;
            }
            tx.send(update).await?;
        }
    }
}

async fn refresh_machine(source: &impl Source, expected: &Identity) -> Result<Machine> {
    loop {
        match expected.verify(source).await {
            Err(error) if !error.is::<IdentityMismatch>() => sleep(RETRY_DELAY).await,
            result => return result,
        }
    }
}

async fn retry_pause(source: &impl Source, expected: &Identity) -> Result<UpdatePause> {
    loop {
        sleep(RETRY_DELAY).await;
        if let Some(pause) = source.read_pause().await {
            expected.verify(source).await?;
            return Ok(pause);
        }
    }
}

async fn read_navigation(source: &impl Source, expected: &Identity) -> Result<Navigation> {
    expected.verify(source).await?;
    let mut nav = source.navigation().await?;
    if expected.is_runner() {
        nav.validate_runner(&expected.id)?;
    }
    nav.normalize();
    Ok(nav)
}

async fn publish_snapshot(
    source: &impl Source,
    expected: &Identity,
    tx: &mpsc::Sender<Update>,
) -> Result<(u64, bool)> {
    let snapshot = read_navigation(source, expected).await?;
    let cursor = snapshot.event_cursor;

    let refreshes = [
        Update::Mcp { id: None },
        Update::PluginSubscriptions { session_id: None },
    ];
    let refreshes = refreshes
        .into_iter()
        .take(if expected.is_runner() { 0 } else { 2 });
    let permits = tx.reserve_many(1 + refreshes.len()).await?;
    let pause = if expected.is_runner() {
        None
    } else {
        source.read_pause().await
    };
    let machine = expected.verify(source).await?;
    let refresh_pause =
        !expected.is_runner() && pause.is_none() && source.pauses().borrow().active();
    if let Some(pause) = pause {
        pause.publish(source.pauses());
    }
    let update = Update::Snapshot(machine, Box::new(snapshot));
    for (permit, update) in permits.zip(std::iter::once(update).chain(refreshes)) {
        permit.send(update);
    }
    Ok((cursor, refresh_pause))
}

trait Source {
    type Socket: Stream<Item = Frame> + Unpin;

    fn pauses(&self) -> &watch::Sender<UpdatePause>;
    async fn read_pause(&self) -> Option<UpdatePause>;
    async fn info(&self) -> Result<Value>;
    async fn navigation(&self) -> Result<Navigation>;
    async fn events(&self, cursor: u64) -> Result<Self::Socket>;
}

impl Source for Client {
    type Socket = Socket;

    fn pauses(&self) -> &watch::Sender<UpdatePause> {
        self.pause_channel()
    }

    async fn read_pause(&self) -> Option<UpdatePause> {
        timeout(RETRY_DELAY, self.get("/v1/restart/drain"))
            .await
            .ok()?
            .ok()
    }

    async fn info(&self) -> Result<Value> {
        self.verify_local_server().await?;
        self.get("/v1/info").await
    }

    async fn navigation(&self) -> Result<Navigation> {
        self.get("/v1/navigation").await
    }

    async fn events(&self, cursor: u64) -> Result<Socket> {
        self.socket(&format!("/v1/events/socket?since={cursor}&sync=1"))
            .await
    }
}

async fn next_frame(socket: &mut (impl Stream<Item = Frame> + Unpin)) -> Result<Message> {
    while let Some(message) = socket.next().await {
        match message? {
            frame @ (Message::Text(_) | Message::Binary(_)) => return Ok(frame),
            Message::Close(_) => break,
            _ => {}
        }
    }
    bail!("The server closed the connection")
}

#[cfg(test)]
mod tests;
