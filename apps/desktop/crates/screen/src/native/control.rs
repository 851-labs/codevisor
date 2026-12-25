use super::{
    CLIPBOARD, CLIPBOARD_SHARING, CONTROL, CURSOR, Channels, DISPLAY, SIMULATOR, clipboard_mode,
    send,
};
use crate::{
    clipboard::{MESSAGE_LIMIT, Sharing, Transfer},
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

pub(super) async fn run(
    channels: Channels,
    commands: &mut InputQueue,
    updates: &Updates,
    switch: watch::Sender<Option<Instant>>,
    simulator: bool,
    rotate: watch::Sender<u8>,
) -> Result<()> {
    let (sender, mut incoming) = mpsc::channel(32);
    let mut readers = JoinSet::new();
    for (&kind, channel) in &channels {
        let tx = sender.clone();
        let stream = channel.clone();
        readers.spawn(async move {
            while let Ok(Some(packet)) = stream.recv().await {
                if packet.payload.len() > MESSAGE_LIMIT
                    || (kind == CURSOR && packet.payload.len() > crate::cursor::MAX_BYTES)
                {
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
    if !simulator {
        updates.send_modify(|view| view.sharing = Sharing::Off);
    }
    let mut display = super::display::Display::default();

    loop {
        let event = tokio::select! {
            Some(done) = readers.join_next() => {
                let kind = done?;
                if matches!(kind, CONTROL | SIMULATOR) {
                    bail!("Host closed the control channel.")
                }
                if matches!(kind, CLIPBOARD | CLIPBOARD_SHARING) {
                    clipboard_closed(kind, &channels, &mut transfer, updates).await?;
                }
                continue
            }
            _ = heartbeat.tick() => Event::Tick,
            Some((kind,msg)) = incoming.recv() => Event::Incoming(kind, msg),
            cmd = commands.recv() => Event::Command(cmd.context("Viewer closed")?),
        };
        let (kind, msg) = match event {
            Event::Tick => {
                if let Some(cancel) = Transfer::expire(&mut transfer, updates, Instant::now()) {
                    send(&channels[&CLIPBOARD], cancel).await?;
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
                            stop_clipboard(&channels, &mut transfer, updates).await?;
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
                        if state.turns() != *rotate.borrow() {
                            rotate.send_replace(state.turns());
                        }
                        updates.send_modify(|s| s.device = state);
                    }
                    continue;
                }
                CURSOR => {
                    crate::cursor::RemoteCursor::receive(updates, &msg);
                    continue;
                }
                DISPLAY => match display.receive(&msg, updates) {
                    Some(response) => (DISPLAY, response),
                    None => continue,
                },
                CLIPBOARD if lease.is_some() => {
                    match Transfer::receive(&mut transfer, &msg, updates) {
                        Some(reply) => (kind, reply),
                        None => continue,
                    }
                }
                _ => continue,
            },
            Event::Command(cmd) => match cmd {
                Command::Control(Some(serial))
                    if !simulator && lease.is_none() && request.is_none() =>
                {
                    let id = Uuid::new_v4();
                    request = Some((id, Instant::now()));
                    updates.send_modify(|s| {
                        s.request = Some(serial);
                        s.access = Access::Requesting;
                    });
                    (CONTROL, json!({"request":{"id":id}}))
                }
                Command::Control(None) => {
                    request = None;
                    stop_clipboard(&channels, &mut transfer, updates).await?;
                    updates.send_modify(|s| {
                        s.access = Access::Viewing;
                        s.request = None;
                        s.clipboard_busy = false;
                    });
                    let Some(id) = lease.take() else { continue };
                    (CONTROL, json!({"release":{"lease":id}}))
                }
                Command::Input(Input::Key(key, down, ..)) if simulator && key.hid != 0 => {
                    (SIMULATOR, json!({"key":{"usage":key.hid,"down":down}}))
                }
                Command::Input(event) if lease.is_some() => {
                    let event = event.native();
                    sequence += 1;
                    (
                        CONTROL,
                        json!({"input":{"lease":lease,"sequence":sequence,"event":event}}),
                    )
                }
                Command::Switch(id) if !simulator => {
                    updates.send_modify(|s| s.switch_to(id));
                    switch.send_replace(Some(Instant::now() + super::SWITCH_TIMEOUT));
                    continue;
                }
                Command::Resize(size, _) if !simulator => match display.request(size) {
                    Some(message) => (DISPLAY, message),
                    None => continue,
                },
                Command::Simulator(msg) if simulator => (SIMULATOR, msg),
                Command::ShareClipboard(Some(mode))
                    if !simulator && lease.is_some() && transfer.is_none() =>
                {
                    if !Sharing::start(updates, mode) {
                        continue;
                    }
                    (CLIPBOARD_SHARING, clipboard_mode(true))
                }
                Command::ShareClipboard(None) if lease.is_some() => {
                    stop_clipboard(&channels, &mut transfer, updates).await?;
                    continue;
                }
                Command::Clipboard(action)
                    if lease.is_some()
                        && transfer.is_none()
                        && !simulator
                        && action.allowed(&updates.borrow()) =>
                {
                    let (t, msg) = Transfer::begin(action);
                    transfer = Some(t);

                    updates.send_modify(|s| s.clipboard_busy = true);
                    (CLIPBOARD, msg)
                }
                _ => continue,
            },
        };
        send(&channels[&kind], msg).await?;
    }
}

async fn clipboard_closed(
    kind: u8,
    channels: &Channels,
    transfer: &mut Option<Transfer>,
    updates: &Updates,
) -> Result<()> {
    if kind == CLIPBOARD {
        let stopped = Sharing::stop(transfer, updates);
        updates.send_modify(|s| s.sharing = Sharing::Unavailable);
        if stopped.sharing {
            send(&channels[&CLIPBOARD_SHARING], clipboard_mode(false)).await?;
        }
        return Ok(());
    }
    let sharing = updates.borrow().sharing.clone();
    if sharing.available() {
        if sharing.active()
            && let Some(cancel) = Sharing::stop(transfer, updates).cancel
        {
            send(&channels[&CLIPBOARD], cancel).await?;
        }
        updates.send_modify(|s| s.sharing = Sharing::Manual);
    }
    Ok(())
}

async fn stop_clipboard(
    channels: &Channels,
    transfer: &mut Option<Transfer>,
    updates: &Updates,
) -> Result<()> {
    let stopped = Sharing::stop(transfer, updates);
    if stopped.sharing {
        send(&channels[&CLIPBOARD_SHARING], clipboard_mode(false)).await?;
    }
    if let Some(cancel) = stopped.cancel {
        send(&channels[&CLIPBOARD], cancel).await?;
    }
    Ok(())
}
