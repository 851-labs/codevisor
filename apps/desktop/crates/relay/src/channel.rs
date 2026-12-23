use crate::{
    Target,
    byte_stream::MAX_CHUNK,
    crypto::{Cipher, TAG_BYTES},
    proxy::{Credentials, Event},
    wire::{self, Header, Kind},
};
use anyhow::{Context, Result, bail, ensure};
use codevisor_net::{ALPN_CHANNELS, MessageKind, MessageStream, NetConnection};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::{Semaphore, mpsc},
    task::JoinHandle,
    time::{sleep, timeout},
};
use uuid::Uuid;

const OUTBOX: usize = 2 * crate::bridge::MAX_CLIENTS + 1;
const WINDOW: usize = 1024 * 1024;
const PING: Duration = Duration::from_secs(10);
const PONG: Duration = Duration::from_secs(5);

type Routes = Arc<Mutex<HashMap<String, Route>>>;

pub struct Session {
    connection: NetConnection,
    task: JoinHandle<Result<()>>,
    out: mpsc::Sender<Vec<u8>>,
    routes: Routes,
    machine: String,
    peer: [u8; 32],
    relay: Arc<crate::Relay>,
    pub browser: Credentials,
}

impl Session {
    pub async fn dial(target: &Target) -> Result<Arc<Self>> {
        let connection = target
            .relay
            .endpoint
            .connect(&target.peer.addr, ALPN_CHANNELS)
            .await?;
        let stream = connection.open_message_stream().await?;
        stream
            .send(MessageKind::Text, &target.relay.device.hello)
            .await?;
        let msg = stream.recv().await?.context("Machine refused connection")?;
        ensure!(msg.kind == MessageKind::Text, "Expected machine welcome");
        let welcome: Value = serde_json::from_slice(&msg.payload)?;
        ensure!(
            welcome["t"] == "welcome" && welcome["protocol"] == 2,
            "Incompatible machine protocol"
        );

        let (out, rx) = mpsc::channel(OUTBOX);
        let routes = Routes::default();
        let machine = target.peer.id.clone();
        let task = tokio::spawn(run(stream, rx, routes.clone(), machine.clone()));
        Ok(Arc::new(Self {
            connection,
            task,
            out,
            routes,
            machine,
            peer: target.peer.key,
            relay: target.relay.clone(),
            browser: Credentials::default(),
        }))
    }

    pub fn alive(&self) -> bool {
        !self.task.is_finished() && !self.out.is_closed()
    }

    pub async fn open(self: &Arc<Self>, kind: &str, params: Value) -> Result<Channel> {
        self.open_channel(kind, params, Framing::Json).await
    }

    pub async fn loopback(self: &Arc<Self>) -> Result<Channel> {
        self.open_channel(
            "byte-stream",
            json!({"service":"codevisor-loopback","version":1}),
            Framing::Bytes,
        )
        .await
    }

    async fn open_channel(
        self: &Arc<Self>,
        kind: &str,
        params: Value,
        framing: Framing,
    ) -> Result<Channel> {
        let id = Uuid::new_v4().to_string();
        let (cipher, ephemeral_key) = Cipher::new(&self.relay.device.key, &self.peer)?;
        let body = serde_json::to_vec(&json!({
            "channelType":kind,"params":params,
            "compress":matches!(framing, Framing::Json),"flowControl":true
        }))?;
        let sealed = cipher.seal(&id, 0, body)?;
        let mut buf = Vec::new();
        wire::append(
            &mut buf,
            &self.machine,
            &id,
            0,
            Kind::Open { ephemeral_key },
            &sealed,
        )?;
        wire::append(
            &mut buf,
            &self.machine,
            &id,
            1,
            Kind::Credit { bytes: WINDOW },
            &[],
        )?;

        // Each client has at most one channel. Retain a queue slot for Drop
        // so cancellation works even when uploads saturate the writer.
        let close = self
            .out
            .clone()
            .reserve_owned()
            .await
            .map_err(|_| anyhow::anyhow!("Machine disconnected"))?;
        let permit = self.out.reserve().await?;
        let (send, rx) = mpsc::channel(2048);
        let flow = Arc::new(Flow {
            out: Semaphore::new(0),
            remaining: AtomicUsize::new(WINDOW),
        });
        let route = Route {
            send,
            seq: 0,
            flow: flow.clone(),
            framing,
        };
        let mut routes = self.routes.lock().unwrap();
        ensure!(self.alive(), "Machine disconnected");
        routes.insert(id.clone(), route);
        permit.send(buf);
        Ok(Channel {
            tx: Sender {
                session: self.clone(),
                id,
                cipher,
                flow,
                seq: Mutex::new(2),
                close: Some(close),
            },
            rx,
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.task.abort();
        self.connection.close(1000, "");
    }
}

struct Flow {
    out: Semaphore,
    remaining: AtomicUsize,
}

enum Framing {
    Json,
    Bytes,
    Finished,
}

struct Route {
    send: mpsc::Sender<Packet>,
    seq: u64,
    flow: Arc<Flow>,
    framing: Framing,
}
pub struct Packet {
    seq: u64,
    data: Vec<u8>,
}

impl Drop for Route {
    fn drop(&mut self) {
        self.flow.out.close();
    }
}

impl Route {
    fn accept(&mut self, header: Header, data: &[u8]) -> Result<()> {
        let frame = header.frame;
        ensure!(frame.seq == self.seq, "Unexpected channel sequence");
        self.seq += 1;
        match frame.kind {
            Kind::Credit { bytes } => {
                ensure!(
                    data.is_empty()
                        && bytes > 0
                        && bytes <= WINDOW.saturating_sub(self.flow.out.available_permits()),
                    "Invalid channel credit"
                );
                self.flow.out.add_permits(bytes);
                if frame.seq == 0 && matches!(self.framing, Framing::Bytes) {
                    Event::InitialCredit.trace();
                }
            }
            Kind::Data => {
                match self.framing {
                    Framing::Json => ensure!(data.len() > TAG_BYTES, "Missing channel framing"),
                    Framing::Bytes if data.len() == TAG_BYTES => self.framing = Framing::Finished,
                    Framing::Bytes => ensure!(
                        (TAG_BYTES + 1..=MAX_CHUNK + TAG_BYTES).contains(&data.len()),
                        "Invalid byte-stream frame"
                    ),
                    Framing::Finished => bail!("Data after byte-stream FIN"),
                }
                self.flow
                    .remaining
                    .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
                        n.checked_sub(data.len())
                    })
                    .map_err(|_| anyhow::anyhow!("Exceeded channel credit"))?;
                self.send
                    .try_send(Packet {
                        seq: frame.seq,
                        data: data.to_vec(),
                    })
                    .map_err(|_| anyhow::anyhow!("Channel overloaded"))?;
            }
            _ => bail!("Unexpected channel control"),
        }
        Ok(())
    }
}

// Keep stream reads and writes independent. Dropping recv mid-message loses framing.
async fn run(
    stream: MessageStream,
    mut rx: mpsc::Receiver<Vec<u8>>,
    routes: Routes,
    machine: String,
) -> Result<()> {
    let (pong, mut replies) = mpsc::channel(1);
    let read = async {
        while let Some(msg) = stream.recv().await? {
            match msg.kind {
                MessageKind::Text => {
                    if serde_json::from_slice::<Value>(&msg.payload)?["t"] == "pong" {
                        let _ = pong.try_send(());
                    }
                }
                MessageKind::Binary => wire::decode(&msg.payload, |header, data| {
                    ensure!(header.machine_id == machine, "Wrong machine");
                    let mut routes = routes.lock().unwrap();
                    let id = header.frame.channel_id.clone();
                    if let Some(route) = routes.get_mut(&id)
                        && (matches!(header.frame.kind, Kind::Close { .. })
                            || route.accept(header, data).is_err())
                    {
                        routes.remove(&id);
                    }
                    Ok(())
                })?,
            }
        }
        bail!("Machine disconnected")
    };
    let write = async {
        while let Some(buf) = rx.recv().await {
            stream.send(MessageKind::Binary, &buf).await?;
        }
        Ok(())
    };
    let heartbeat = async {
        loop {
            sleep(PING).await;
            let _ = replies.try_recv();
            timeout(PONG, async {
                stream.send(MessageKind::Text, br#"{"t":"ping"}"#).await?;
                replies.recv().await.context("Machine disconnected")
            })
            .await??;
        }
    };
    let result = tokio::select! {r=read=>r,r=write=>r,r=heartbeat=>r};
    rx.close();
    routes.lock().unwrap().clear();
    result
}

pub struct Channel {
    pub tx: Sender,
    pub rx: mpsc::Receiver<Packet>,
}

pub struct Sender {
    session: Arc<Session>,
    id: String,
    cipher: Cipher,
    flow: Arc<Flow>,
    seq: Mutex<u64>,
    close: Option<mpsc::OwnedPermit<Vec<u8>>>,
}

impl Channel {
    pub async fn next<T: DeserializeOwned>(&mut self) -> Result<T> {
        receive(&self.tx, &mut self.rx).await
    }
}

pub async fn receive<T: DeserializeOwned>(
    tx: &Sender,
    rx: &mut mpsc::Receiver<Packet>,
) -> Result<T> {
    let plain = tx.receive_bytes(rx).await?;
    let value = wire::unframe(&plain)?;
    tx.grant(plain.len() + TAG_BYTES).await?;
    Ok(value)
}

impl Sender {
    pub async fn receive_bytes(&self, rx: &mut mpsc::Receiver<Packet>) -> Result<Vec<u8>> {
        let packet = rx.recv().await.context("Machine channel closed")?;
        self.cipher.open(&self.id, packet.seq, packet.data)
    }

    pub async fn grant(&self, bytes: usize) -> Result<()> {
        if self.flow.out.is_closed() {
            return Ok(());
        }
        let permit = self.session.out.reserve().await?;
        self.flow.remaining.fetch_add(bytes, Ordering::Relaxed);
        self.emit(permit, Kind::Credit { bytes }, Vec::new())
    }

    pub async fn send(&self, frame: &impl serde::Serialize) -> Result<()> {
        let mut payload = vec![0];
        serde_json::to_writer(&mut payload, frame)?;
        self.send_bytes(payload).await
    }

    pub async fn send_bytes(&self, payload: Vec<u8>) -> Result<()> {
        let bytes = payload.len() + TAG_BYTES;
        ensure!(bytes <= WINDOW, "Message exceeds machine receive window");
        let credit = self.flow.out.acquire_many(bytes as u32).await?;
        let permit = self.session.out.reserve().await?;
        ensure!(!self.flow.out.is_closed(), "Machine channel closed");
        credit.forget();
        self.emit(permit, Kind::Data, payload)
    }

    fn emit(&self, permit: mpsc::Permit<'_, Vec<u8>>, kind: Kind, body: Vec<u8>) -> Result<()> {
        let mut seq = self.seq.lock().unwrap();
        let data = if matches!(kind, Kind::Data) {
            self.cipher.seal(&self.id, *seq, body)?
        } else {
            body
        };
        let mut buf = Vec::new();
        wire::append(&mut buf, &self.session.machine, &self.id, *seq, kind, &data)?;
        *seq += 1;
        permit.send(buf);
        Ok(())
    }
}

impl Drop for Sender {
    fn drop(&mut self) {
        let active = self.session.routes.lock().unwrap().remove(&self.id);
        if active.is_none() {
            return;
        }
        let mut buf = Vec::new();
        let kind = Kind::Close {
            reason: "done".into(),
        };
        if wire::append(
            &mut buf,
            &self.session.machine,
            &self.id,
            *self.seq.get_mut().unwrap(),
            kind,
            &[],
        )
        .is_ok()
            && let Some(permit) = self.close.take()
        {
            permit.send(buf);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(seq: u64, kind: Kind) -> Header {
        Header {
            machine_id: "machine".into(),
            frame: wire::Frame {
                channel_id: "ch".into(),
                seq,
                kind,
            },
        }
    }

    fn channel() -> (Route, mpsc::Receiver<Packet>) {
        let (send, rx) = mpsc::channel(2);
        let flow = Arc::new(Flow {
            out: Semaphore::new(0),
            remaining: AtomicUsize::new(WINDOW),
        });
        (
            Route {
                seq: 0,
                send,
                flow,
                framing: Framing::Json,
            },
            rx,
        )
    }

    #[test]
    fn only_delivers_data_within_granted_sealed_byte_window() -> Result<()> {
        let (mut route, mut inbox) = channel();
        route.accept(frame(0, Kind::Data), &vec![7; WINDOW - 16])?;
        assert_eq!(inbox.try_recv()?.data.len(), WINDOW - 16);
        assert!(route.accept(frame(1, Kind::Data), &[0; 17]).is_err());
        assert!(inbox.try_recv().is_err());
        Ok(())
    }

    #[test]
    fn sealed_fin_and_chunk_size_are_specific_to_byte_streams() -> Result<()> {
        let (mut route, mut inbox) = channel();
        assert!(route.accept(frame(0, Kind::Data), &[0; 16]).is_err());
        let (mut route, mut inbox_bytes) = channel();
        route.framing = Framing::Bytes;
        route.accept(frame(0, Kind::Data), &vec![0; 65552])?;
        route.accept(frame(1, Kind::Data), &[0; 16])?;
        assert_eq!(inbox_bytes.try_recv()?.data.len(), 65552);
        assert_eq!(inbox_bytes.try_recv()?.data.len(), 16);
        assert!(route.accept(frame(2, Kind::Data), &[0; 17]).is_err());
        assert!(inbox.try_recv().is_err() && inbox_bytes.try_recv().is_err());
        for length in [0, 15, 65553] {
            let (mut route, _rx) = channel();
            route.framing = Framing::Bytes;
            assert!(
                route
                    .accept(frame(0, Kind::Data), &vec![0; length])
                    .is_err()
            );
        }
        Ok(())
    }

    #[test]
    fn grants_share_sequence_with_data_and_cannot_be_replayed() -> Result<()> {
        let (mut route, mut inbox) = channel();
        let flow = route.flow.clone();
        let credit = || frame(0, Kind::Credit { bytes: 35 });
        route.accept(credit(), &[])?;
        assert!(flow.out.try_acquire_many(36).is_err());
        flow.out.try_acquire_many(35)?.forget();
        route.accept(frame(1, Kind::Data), &[0; 17])?;
        assert_eq!(inbox.try_recv()?.seq, 1);
        assert!(route.accept(credit(), &[]).is_err());
        assert!(flow.out.try_acquire().is_err());
        drop(route);
        assert!(flow.out.is_closed());
        Ok(())
    }
}
