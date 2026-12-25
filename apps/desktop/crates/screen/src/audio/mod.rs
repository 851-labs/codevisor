mod buffer;
mod native;
pub(crate) use native::run as run_native;
mod output;
#[cfg(test)]
mod tests;

use crate::session::Updates;
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU8, Ordering},
};
use tokio::sync::{mpsc, watch};

const PACKET_FRAMES: usize = 960;
const MAX_PACKET: usize = 4096;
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
        self.offer(|| Packet::parse(bytes));
    }

    pub(super) fn receive_encoded(&self, text: &str) {
        const ENCODED_LIMIT: usize = MAX_PACKET.div_ceil(3) * 4;
        if text.len() > ENCODED_LIMIT {
            return;
        }
        self.offer(|| {
            let mut bytes = [0; MAX_PACKET];
            let length = STANDARD.decode_slice(text, &mut bytes).ok()?;
            Packet::parse(&bytes[..length])
        });
    }

    fn offer(&self, packet: impl FnOnce() -> Option<Packet>) {
        if let Ok(slot) = self.0.try_lock()
            && let Some(sender) = slot.as_ref()
            && let Ok(permit) = sender.try_reserve()
            && let Some(packet) = packet()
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
        if !(17..=MAX_PACKET).contains(&bytes.len()) || bytes[..2] != [1, 2] {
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

struct Player<'a> {
    control: Control,
    settings: watch::Receiver<Settings>,
    updates: &'a Updates,
}

impl<'a> Player<'a> {
    fn new(updates: &'a Updates) -> Self {
        let (control, settings) = Control::new();
        updates.send_modify(|s| s.sound = Some(control.clone()));
        Self {
            control,
            settings,
            updates,
        }
    }

    fn fail(&self, message: &'static str) {
        self.control.failed(message);
        self.updates
            .send_modify(|s| s.sound = Some(self.control.clone()));
    }

    fn unavailable(self) {
        drop(self.settings);
        self.control
            .failed("Sound is unavailable over this connection.");
        self.updates.send_modify(|s| s.sound = Some(self.control));
    }
}

pub(super) async fn run_vnc(stream: impl Subscription, sink: &Sink, updates: &Updates) {
    let mut player = Player::new(updates);
    let _ = player.playback(stream, sink).await;
    player.unavailable();
}

async fn enabled(settings: &mut watch::Receiver<Settings>) -> Result<()> {
    while !settings.borrow_and_update().enabled {
        settings.changed().await?;
    }
    Ok(())
}

impl Player<'_> {
    async fn playback(&mut self, mut stream: impl Subscription, sink: &Sink) -> Result<()> {
        loop {
            enabled(&mut self.settings).await?;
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
                .listen(&mut self.settings, sender, &mut status, &mut stream)
                .await?;
            if failed {
                self.fail("Couldn’t play sound. Check your audio output and try again.");
            }
            let _ = worker.await;
        }
    }
}

pub(super) trait Subscription: Send {
    fn set_audio(&mut self, enabled: bool) -> impl Future<Output = Result<()>> + Send;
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
        stream: &mut impl Subscription,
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
                    stream.set_audio(true).await?;
                    *self.sink.0.lock().unwrap() = pending.take();
                }
            }
        };
        let subscribed = pending.is_none();
        drop(self);
        if subscribed {
            stream.set_audio(false).await?;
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
