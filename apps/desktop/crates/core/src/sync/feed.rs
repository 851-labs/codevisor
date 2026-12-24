use super::{IdentityMismatch, Update, events::Events, valid_id};
use crate::{
    Client, Socket,
    navigation::{Machine, Navigation},
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{Stream, StreamExt};
use serde_json::Value;
use std::time::Duration;
use tokio::{
    sync::mpsc,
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
    crate::spawn(run(client, Identity::pin(expected), tx, reloads));
    Feed { updates, reload }
}

pub async fn verify_machine(mut client: Client, expected: &Machine) -> Result<()> {
    Identity::pin(expected)
        .context(IdentityMismatch)?
        .verify(&mut client)
        .await?;
    Ok(())
}

pub async fn verified_navigation(mut client: Client, expected: &Machine) -> Result<Navigation> {
    let identity = Identity::pin(expected).context(IdentityMismatch)?;
    let nav = read_navigation(&mut client, &identity).await?;
    identity.verify(&mut client).await?;
    Ok(nav)
}

struct Identity {
    id: String,
    instance: String,
}

impl Identity {
    fn pin(expected: &Machine) -> Option<Self> {
        let instance = expected.machine_id.as_deref()?;
        if !valid_id(&expected.id) || !valid_id(instance) {
            return None;
        }
        Some(Self {
            id: expected.id.clone(),
            instance: instance.to_owned(),
        })
    }

    async fn verify(&self, source: &mut impl Source) -> Result<Machine> {
        let info = source.info().await?;
        let matches = info["id"].as_str() == Some(self.id.as_str())
            && info["machineId"].as_str() == Some(self.instance.as_str());
        ensure!(matches, IdentityMismatch);
        serde_json::from_value(info).context("Invalid server information")
    }
}

async fn run(
    mut source: impl Source,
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
            result = follow(&mut source, &expected, &tx) => result,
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
    source: &mut impl Source,
    expected: &Identity,
    tx: &mpsc::Sender<Update>,
) -> Result<()> {
    let cursor = publish_snapshot(source, expected, tx).await?;
    let mut socket = source.events(cursor).await?;
    expected.verify(source).await?;

    let mut events = Events::new(&expected.id, cursor);
    loop {
        let update = tokio::select! {
            biased;
            _ = events.mcp_due() => events.take_mcp(),
            frame = timeout(FRAME_TIMEOUT, next_frame(&mut socket)) => {
                let message = frame??;
                events.decode(&message.into_data())?
            }
        };
        if let Some(update) = update {
            tx.send(update).await?;
        }
    }
}

async fn read_navigation(source: &mut impl Source, expected: &Identity) -> Result<Navigation> {
    expected.verify(source).await?;
    let mut nav = source.navigation().await?;
    nav.normalize();
    Ok(nav)
}

async fn publish_snapshot(
    source: &mut impl Source,
    expected: &Identity,
    tx: &mpsc::Sender<Update>,
) -> Result<u64> {
    let snapshot = read_navigation(source, expected).await?;
    let cursor = snapshot.event_cursor;

    let refreshes = [
        Update::Mcp { id: None },
        Update::PluginSubscriptions { session_id: None },
    ];
    let permits = tx.reserve_many(1 + refreshes.len()).await?;
    let machine = expected.verify(source).await?;
    let update = Update::Snapshot(machine, Box::new(snapshot));
    for (permit, update) in permits.zip(std::iter::once(update).chain(refreshes)) {
        permit.send(update);
    }
    Ok(cursor)
}

trait Source {
    type Socket: Stream<Item = Frame> + Unpin;

    async fn info(&mut self) -> Result<Value>;
    async fn navigation(&mut self) -> Result<Navigation>;
    async fn events(&mut self, cursor: u64) -> Result<Self::Socket>;
}

impl Source for Client {
    type Socket = Socket;

    async fn info(&mut self) -> Result<Value> {
        self.verify_development_server().await?;
        self.get("/v1/info").await
    }

    async fn navigation(&mut self) -> Result<Navigation> {
        self.get("/v1/navigation").await
    }

    async fn events(&mut self, cursor: u64) -> Result<Socket> {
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
