use super::{CLIPBOARD, CONTROL, Channels, DISPLAY, SIMULATOR, send};
use crate::{
    clipboard::Transfer,
    input::Input,
    session::{Access, Command, InputQueue, Updates},
};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
    time::{self, Instant},
};
use uuid::Uuid;

// MessageStream::recv reads a length and then a body. Never cancel a partial
// read when another channel, user input or a heartbeat becomes ready.
pub(super) async fn run(
    channels: Channels,
    commands: &mut InputQueue,
    updates: &Updates,
    switch: watch::Sender<Option<String>>,
    simulator: bool,
    media: &codevisor_media::MediaSession,
) -> Result<()> {
    let (sender, mut incoming) = mpsc::channel(32);
    let mut readers = JoinSet::new();
    for (&kind, channel) in &channels {
        let tx = sender.clone();
        let stream = channel.clone();
        readers.spawn(async move {
            while let Ok(Some(packet)) = stream.recv().await {
                if packet.payload.len() > 81920 {
                    continue;
                }
                if let Ok(mut value) = serde_json::from_slice::<Value>(&packet.payload)
                    && value["version"] == 1
                    && value["message"].is_object()
                    && tx.send((kind, value["message"].take())).await.is_err()
                {
                    break;
                }
            }
            kind
        });
    }
    enum Event {
        Tick,
        Incoming(u8, Value),
        Command(Command),
    }
    let mut lease: Option<Uuid> = None;
    let mut request: Option<(Uuid, Instant)> = None;
    let mut sequence = 0u64;
    let mut heartbeat = time::interval(Duration::from_secs(1));
    let mut transfer = None;
    let mut clip_started = Instant::now();
    loop {
        let event = tokio::select! {
            Some(done) = readers.join_next() => {
                if matches!(done?, CONTROL | SIMULATOR) {
                    bail!("Host closed the control channel.")
                }
                continue
            }
            _ = heartbeat.tick() => Event::Tick,
            Some((kind,msg)) = incoming.recv() => Event::Incoming(kind, msg),
            cmd = commands.recv() => Event::Command(cmd.context("Viewer closed")?),
        };
        let (kind, msg) = match event {
            Event::Tick => {
                if transfer.is_some() && clip_started.elapsed() > Duration::from_secs(10) {
                    transfer = None;
                    updates.send_modify(|s| {
                        s.clipboard_busy = false;
                        s.notice = Some("Clipboard transfer timed out.".into());
                    });
                }
                if request
                    .is_some_and(|(_, at): (Uuid, Instant)| at.elapsed() >= Duration::from_secs(3))
                {
                    request = None;
                    updates.send_modify(|s| {
                        s.access =
                            Access::Denied("The host did not grant control. Try again.".into())
                    });
                }
                let Some(id) = lease else { continue };
                (CONTROL, json!({"heartbeat":{"lease":id}}))
            }
            Event::Incoming(kind, msg) => match kind {
                CONTROL => {
                    let uuid = |v: &Value| Uuid::parse_str(v.as_str()?).ok();
                    if let Some(id) = uuid(&msg["grant"]["lease"]) {
                        if lease == Some(id) {
                            continue;
                        }
                        if request.is_none()
                            || uuid(&msg["grant"]["request"]) != request.map(|(id, _)| id)
                        {
                            send(&channels[&CONTROL], json!({"release":{"lease":id}})).await?;
                            continue;
                        }
                        request = None;
                        lease = Some(id);
                        sequence = 0;
                        updates.send_modify(|s| s.access = Access::Granted);
                    }
                    for key in ["denied", "revoked"] {
                        let matches = if key == "denied" {
                            request.is_some()
                                && request.map(|(id, _)| id) == uuid(&msg[key]["request"])
                        } else {
                            lease.is_some() && lease == uuid(&msg[key]["lease"])
                        };
                        if matches {
                            lease = None;
                            request = None;
                            transfer = None;
                            updates.send_modify(|s| s.clipboard_busy = false);
                            updates.send_modify(|s| {
                                s.access = Access::Denied(
                                    msg[key]["reason"]
                                        .as_str()
                                        .unwrap_or("Control unavailable.")
                                        .into(),
                                )
                            });
                        }
                    }
                    continue;
                }
                SIMULATOR => {
                    if let Ok(state) = serde_json::from_value::<crate::simulator::DeviceState>(
                        msg["state"]["_0"].clone(),
                    ) {
                        // Rotation can arrive while the simulator display is idle.
                        if state.turns() != updates.borrow().device.turns() {
                            let count = updates
                                .borrow()
                                .picture
                                .as_ref()
                                .map_or(0, |p| p.stripes.len());
                            for stream in 0..count {
                                media.request_refresh(stream as u8, true);
                            }
                        }
                        updates.send_modify(|s| s.device = state);
                    }
                    continue;
                }
                DISPLAY => {
                    if msg.get("ready").is_some() {
                        updates.send_modify(|s| s.resizable = true);
                    }
                    if let Some(reason) = msg["unavailable"]["_0"].as_str() {
                        updates.send_modify(|s| {
                            s.resizable = false;
                            s.notice = Some(reason.into());
                        });
                    }
                    continue;
                }
                CLIPBOARD => match Transfer::receive(&mut transfer, &msg, updates) {
                    Some(reply) => (kind, reply),
                    None => continue,
                },
                _ => continue,
            },
            Event::Command(cmd) => match cmd {
                Command::Control(true) if !simulator && lease.is_none() && request.is_none() => {
                    let id = Uuid::new_v4();
                    request = Some((id, Instant::now()));
                    updates.send_modify(|s| s.access = Access::Requesting);
                    (CONTROL, json!({"request":{"id":id}}))
                }
                Command::Control(false) => {
                    request = None;
                    transfer = None;
                    updates.send_modify(|s| {
                        s.access = Access::Viewing;
                        s.clipboard_busy = false;
                    });
                    let Some(id) = lease.take() else { continue };
                    (CONTROL, json!({"release":{"lease":id}}))
                }
                Command::Input(Input::Key(key, down, ..)) if simulator && key.hid != 0 => {
                    (SIMULATOR, json!({"key":{"usage":key.hid,"down":down}}))
                }
                Command::Input(event) if lease.is_some() => {
                    let event = match event {
                        Input::Key(k, true, ..) if k.mac == 255 => {
                            json!({"text":{"_0":char::from_u32(k.sym&0xffffff).unwrap_or_default()}})
                        }
                        Input::Key(k, false, ..) if k.mac == 255 => continue,
                        _ => event.native(),
                    };
                    sequence += 1;
                    (
                        CONTROL,
                        json!({"input":{"lease":lease,"sequence":sequence,"event":event}}),
                    )
                }
                Command::Switch(id) if !simulator => {
                    switch.send_replace(Some(id));
                    continue;
                }
                Command::Resize(size) if !simulator => (
                    DISPLAY,
                    match size {
                        Some((w, h)) => json!({"resize":{"width":w,"height":h}}),
                        None => json!({"restore":{}}),
                    },
                ),
                Command::Simulator(msg) if simulator => (SIMULATOR, msg),
                Command::Clipboard(action) if lease.is_some() && transfer.is_none() => {
                    let (t, msg) = Transfer::begin(action);
                    transfer = Some(t);
                    clip_started = Instant::now();
                    updates.send_modify(|s| s.clipboard_busy = true);
                    (CLIPBOARD, msg)
                }
                _ => continue,
            },
        };
        time::timeout(Duration::from_secs(5), send(&channels[&kind], msg))
            .await
            .context("The control channel stopped responding.")??;
    }
}
