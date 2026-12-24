mod buffer;
mod output;
#[cfg(test)]
mod tests;

use crate::session::Updates;
use anyhow::Result;
use codevisor_net::{MessageKind, MessageStream, NetConnection};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch},
    time::timeout,
};

const CHANNEL: u8 = 7;
const SUBSCRIBE: [u8; 2] = [1, 0];
const UNSUBSCRIBE: [u8; 2] = [1, 1];
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const PACKET_FRAMES: usize = 960;
const RATE: u32 = 48_000;

#[derive(Clone)]
pub(crate) struct Control(watch::Sender<Settings>);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct Settings {
    pub enabled: bool,
    pub volume: u8,
    pub error: Option<&'static str>,
}

impl Control {
    fn new() -> (Self, watch::Receiver<Settings>) {
        let (tx, rx) = watch::channel(Settings {
            enabled: false,
            volume: 100,
            error: None,
        });
        (Self(tx), rx)
    }

    pub fn settings(&self) -> Settings {
        *self.0.borrow()
    }

    pub fn available(&self) -> bool {
        !self.0.is_closed()
    }

    pub fn apply(&self, original: Settings, enabled: bool, volume: u8) {
        let volume = volume.min(100);
        if !self.available() || (enabled, volume) == (original.enabled, original.volume) {
            return;
        }
        self.0.send_if_modified(|current| {
            if *current != original {
                return false;
            }
            *current = Settings {
                enabled,
                volume,
                error: None,
            };
            true
        });
    }

    fn failed(&self, message: &'static str) {
        self.0.send_modify(|state| {
            state.enabled = false;
            state.error = Some(message);
        });
    }
}

#[derive(Default)]
pub(super) struct Sink(Mutex<Option<mpsc::Sender<Packet>>>);

impl Sink {
    pub(super) fn receive(&self, bytes: &[u8]) {
        if let Ok(slot) = self.0.try_lock()
            && let Some(sender) = slot.as_ref()
            && let Ok(permit) = sender.try_reserve()
            && let Some(packet) = Packet::parse(bytes)
        {
            permit.send(packet);
        }
    }
}

struct Packet {
    sequence: u32,
    payload: Box<[u8]>,
}

impl Packet {
    fn parse(bytes: &[u8]) -> Option<Self> {
        if !(17..=4096).contains(&bytes.len()) || bytes[..2] != [1, 2] {
            return None;
        }
        let frames = u16::from_be_bytes([bytes[14], bytes[15]]);
        if usize::from(frames) != PACKET_FRAMES {
            return None;
        }
        Some(Self {
            sequence: u32::from_be_bytes(bytes[2..6].try_into().ok()?),
            payload: bytes[16..].into(),
        })
    }
}

pub(super) async fn run(connection: &NetConnection, sink: &Sink, updates: &Updates) {
    let (control, mut settings) = Control::new();
    updates.send_modify(|s| s.sound = Some(control.clone()));
    if enabled(&mut settings).await.is_ok() {
        let open = async {
            let stream = connection.open_message_stream().await?;
            stream.send(MessageKind::Binary, &[CHANNEL]).await?;
            Ok::<_, anyhow::Error>(stream)
        };
        if let Ok(Ok(stream)) = timeout(IO_TIMEOUT, open).await {
            tokio::select! {
                _ = read(&stream, sink) => {},
                _ = playback(&stream, sink, &control, &mut settings, updates) => {},
            }
        }
        control.failed("Sound is unavailable over this connection.");
        drop(settings);
        updates.send_modify(|s| s.sound = Some(control));
    }
}

async fn enabled(settings: &mut watch::Receiver<Settings>) -> Result<()> {
    while !settings.borrow_and_update().enabled {
        settings.changed().await?;
    }
    Ok(())
}

async fn read(stream: &MessageStream, sink: &Sink) -> Result<()> {
    while let Some(message) = stream.recv().await? {
        if message.kind == MessageKind::Binary {
            sink.receive(&message.payload);
        }
    }
    Ok(())
}

async fn playback(
    stream: &MessageStream,
    sink: &Sink,
    control: &Control,
    settings: &mut watch::Receiver<Settings>,
    updates: &Updates,
) -> Result<()> {
    loop {
        enabled(settings).await?;
        let (sender, packets) = mpsc::channel(4);
        let (events, mut status) = mpsc::channel(2);
        let volume = Arc::new(AtomicU8::new(0));
        let output = output::Output {
            packets,
            events,
            volume: volume.clone(),
        };
        let worker = tokio::task::spawn_blocking(move || output.run());
        let listener = Listener { sink, volume };
        let failed = listener
            .listen(settings, sender, &mut status, stream)
            .await?;
        if failed {
            control.failed("Couldn’t play sound. Check your audio output and try again.");
            updates.send_modify(|s| s.sound = Some(control.clone()));
        }
        let _ = worker.await;
    }
}

trait Subscription: Sync {
    fn send_audio(&self, message: [u8; 2]) -> impl Future<Output = Result<()>> + Send;
}

impl Subscription for MessageStream {
    async fn send_audio(&self, message: [u8; 2]) -> Result<()> {
        timeout(IO_TIMEOUT, self.send(MessageKind::Binary, &message)).await?
    }
}

enum Event {
    Ready,
    Failed,
}

struct Listener<'a> {
    sink: &'a Sink,
    volume: Arc<AtomicU8>,
}

impl Listener<'_> {
    async fn listen(
        self,
        settings: &mut watch::Receiver<Settings>,
        sender: mpsc::Sender<Packet>,
        status: &mut mpsc::Receiver<Event>,
        stream: &impl Subscription,
    ) -> Result<bool> {
        let mut pending = Some(sender);
        let failed = loop {
            let state = *settings.borrow_and_update();
            if !state.enabled {
                break false;
            }
            self.volume.store(state.volume, Ordering::Relaxed);
            tokio::select! {
                biased;
                changed = settings.changed() => changed?,
                event = status.recv() => {
                    let Some(Event::Ready) = event else { break true };
                    stream.send_audio(SUBSCRIBE).await?;
                    *self.sink.0.lock().unwrap() = pending.take();
                }
            }
        };
        let subscribed = pending.is_none();
        drop(self);
        if subscribed {
            stream.send_audio(UNSUBSCRIBE).await?;
        }
        Ok(failed)
    }
}

impl Drop for Listener<'_> {
    fn drop(&mut self) {
        self.volume.store(0, Ordering::Relaxed);
        self.sink.0.lock().unwrap().take();
    }
}
