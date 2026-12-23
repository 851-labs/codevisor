mod frame;
use crate::{
    api::Host,
    clipboard::{ClipboardAction, Transfer},
    input::{Input, Pointer},
    session::{Access, Command, InputQueue, Picture, Pictures, Updates},
};
use anyhow::{Context, Result, bail};
use futures_util::{SinkExt, StreamExt, future::BoxFuture, stream::FuturesUnordered};
use rfb::{PixelFormat, VncConnector, VncEncoding as Encoding, VncEvent, X11Event};
use serde_json::{Value, json};
use std::{future::Ready, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::mpsc,
    time,
};
use tokio_tungstenite::tungstenite::Message;

pub async fn view(
    host: &Host,
    display: &str,
    lease: bool,
    commands: &mut InputQueue,
    updates: &Updates,
    pictures: Pictures,
) -> Result<()> {
    let path = format!(
        "/v1/screen-sharing/vnc/socket?displayId={}",
        desktop_core::segment(display)
    );
    let socket = host.client.socket(&path).await?;
    let (mut sink, mut source) = socket.split();
    let (pipe, client) = tokio::io::duplex(256 * 1024);
    let (mut reader, mut writer) = tokio::io::split(pipe);
    let (send, mut outbound) = mpsc::channel::<Value>(16);
    let (incoming, mut events) = mpsc::channel::<Value>(16);
    let read = async move {
        while let Some(packet) = source.next().await {
            match packet? {
                Message::Binary(bytes) => writer.write_all(&bytes).await?,
                Message::Text(text) => {
                    if let Ok(value) = serde_json::from_str(&text) {
                        incoming.send(value).await?;
                    }
                }
                Message::Close(reason) => bail!(
                    "{}",
                    reason
                        .map(|r| r.reason.to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "Desktop disconnected.".into())
                ),
                _ => {}
            }
        }
        bail!("Desktop disconnected.")
    };
    let write = async move {
        let mut buf = [0; 16384];
        loop {
            let message = tokio::select! {
                n = reader.read(&mut buf) => {
                    let n = n?;
                    if n == 0 { bail!("VNC closed.") }
                    Message::binary(buf[..n].to_vec())
                }
                Some(value)=outbound.recv()=>Message::text(value.to_string()),
            };
            sink.send(message).await?;
        }
    };
    let session = async {
        let vnc = Arc::new(
            VncConnector::<_, Ready<Result<String, rfb::VncError>>>::new(client)
                .allow_shared(true)
                .set_pixel_format(PixelFormat::bgra())
                .add_encoding(Encoding::Tight)
                .add_encoding(Encoding::Zrle)
                .add_encoding(Encoding::CopyRect)
                .add_encoding(Encoding::Raw)
                .add_encoding(Encoding::DesktopSizePseudo)
                .add_encoding(Encoding::ExtendedDesktopSizePseudo)
                .add_encoding(Encoding::LastRectPseudo)
                .build()?
                .try_start()
                .await?
                .finish()?,
        );
        updates.send_modify(|s| s.step = "Waiting for the screen…");
        if lease {
            send.send(json!({"type":"release"})).await?;
        }
        let mut frame = frame::Frame::default();
        let mut buttons = 0;
        let mut clip = None;
        let mut relay = false;
        let mut transfer = None;
        let mut pending: Option<time::Instant> = None;
        // A resize completes only after processing a response on this socket.
        // Drive the request alongside frame reads, and cancel it on disconnect.
        let mut changes = FuturesUnordered::<BoxFuture<'_, Result<()>>>::new();
        let mut control = false;
        let mut refresh = time::interval(Duration::from_millis(33));
        refresh.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
        vnc.input(X11Event::FullRefresh).await?;
        enum Event {
            Frame(VncEvent),
            Changed(Result<()>),
            Tick,
            Lease(Value),
            Command(Command),
        }
        loop {
            let event = tokio::select! {
                Some(result) = changes.next(), if !changes.is_empty() => Event::Changed(result),
                event = vnc.recv_event() => Event::Frame(event?),
                _ = refresh.tick() => Event::Tick,
                Some(event) = events.recv() => Event::Lease(event),
                cmd = commands.recv() => Event::Command(cmd.context("Viewer closed")?),
            };
            match event {
                Event::Frame(event) => match event {
                    VncEvent::Text(text) => {
                        clip = (!relay && text.len() <= crate::clipboard::LIMIT).then_some(text)
                    }
                    event => {
                        frame.update(event)?;
                        let resize = display == "vnc:desktop" && vnc.desktop_layout().is_some();
                        updates.send_if_modified(|s| {
                            let changed = s.resizable != resize;
                            s.resizable = resize;
                            changed
                        });
                    }
                },
                Event::Changed(result) => {
                    updates.send_modify(|s| s.notice = result.err().map(|e| e.to_string()))
                }
                Event::Tick => {
                    if let Some(cancel) = Transfer::expire(&mut transfer, updates) {
                        send.send(clipboard_frame(cancel)).await?;
                    }
                    if pending.is_some_and(|at| at.elapsed() >= Duration::from_secs(3)) {
                        pending = None;
                        send.send(json!({"type":"release"})).await?;
                        updates.send_modify(|s| {
                            s.access =
                                Access::Denied("The host did not grant control. Try again.".into())
                        });
                    }
                    if frame.dirty {
                        pictures
                            .send_replace(Some(Arc::new(Picture::single(frame.pixels.clone()))));
                        frame.dirty = false;
                    }
                    vnc.input(X11Event::Refresh).await?;
                }
                Event::Lease(event) => match event["type"].as_str() {
                    Some("clipboard-host") if event["richContent"] == true => {
                        relay = true;
                        clip = None;
                        send.send(json!({"type":"clipboard-viewer","sharing":false}))
                            .await?;
                    }
                    Some("clipboard") if relay && control && event["version"] == 1 => {
                        if let Some(reply) =
                            Transfer::receive(&mut transfer, &event["message"], updates)
                        {
                            send.send(clipboard_frame(reply)).await?;
                        }
                    }
                    Some("granted") if pending.is_some() => {
                        pending = None;
                        control = true;
                        updates.send_modify(|s| s.access = Access::Granted);
                    }
                    Some("revoked") => {
                        pending = None;
                        control = false;
                        Transfer::cancel(&mut transfer, updates, None);
                        buttons = 0;
                        let name = event["by"].as_str().unwrap_or("Another viewer");
                        updates.send_modify(|s| {
                            s.access = Access::Denied(format!("{name} took control."))
                        });
                    }
                    _ => {}
                },
                Event::Command(cmd) => match cmd {
                    Command::Control(wanted) => {
                        if wanted && (control || pending.is_some()) {
                            continue;
                        }
                        if let Some(cancel) = Transfer::cancel(&mut transfer, updates, None) {
                            send.send(clipboard_frame(cancel)).await?;
                        }
                        pending = (wanted && lease).then(time::Instant::now);
                        control = wanted && !lease;
                        buttons = 0;
                        if lease {
                            send.send(if wanted {
                                json!({"type":"request","name":"Codevisor Desktop"})
                            } else {
                                json!({"type":"release"})
                            })
                            .await?;
                        }
                        updates.send_modify(|s| {
                            s.access = if pending.is_some() {
                                Access::Requesting
                            } else if control {
                                Access::Granted
                            } else {
                                Access::Viewing
                            }
                        });
                    }
                    Command::Input(input) if control => {
                        for event in translate(input, frame.pixels.dimensions(), &mut buttons) {
                            vnc.input(event).await?;
                        }
                    }
                    Command::Resize(size) if updates.borrow().resizable => {
                        let default = updates
                            .borrow()
                            .display()
                            .and_then(|d| d.default_width.zip(d.default_height));
                        if let Some((w, h)) = size.or(default) {
                            let client = vnc.clone();
                            changes.push(Box::pin(async move {
                                time::timeout(Duration::from_secs(5), client.resize_desktop(w, h))
                                    .await
                                    .context("The display resize timed out.")?
                                    .map_err(|e| {
                                        anyhow::anyhow!("Couldn’t resize the desktop. {e}")
                                    })?;
                                Ok(())
                            }));
                        }
                    }
                    Command::Scale(scale) => {
                        changes.push(Box::pin(host.set_scale(display, scale)));
                    }
                    Command::Clipboard(action) if control && relay && transfer.is_none() => {
                        let (next, msg) = Transfer::start(action, true);
                        transfer = Some(next);
                        updates.send_modify(|s| s.clipboard_busy = true);
                        send.send(clipboard_frame(msg)).await?;
                    }
                    Command::Clipboard(action) if control && !relay => match action {
                        ClipboardAction::Send(text) => vnc.input(X11Event::CopyText(text)).await?,
                        ClipboardAction::Get => updates.send_modify(|s| {
                            if let Some(text) = clip.clone() {
                                s.clipboard = Some(Arc::new(text))
                            } else {
                                s.notice = Some("No clipboard text received yet.".into())
                            }
                        }),
                    },
                    _ => {}
                },
            }
        }
    };
    tokio::select! {res=read=>res,res=write=>res,res=session=>res}
}

fn clipboard_frame(message: Value) -> Value {
    json!({"type":"clipboard","version":1,"message":message})
}

fn translate(input: Input, (width, height): (u32, u32), buttons: &mut u8) -> Vec<X11Event> {
    let pointer = |p: Pointer, b| {
        let pixel = |v: f32, n: u32| ((v * n as f32) as u32).min(n.saturating_sub(1)) as u16;
        X11Event::PointerEvent((pixel(p.x, width), pixel(p.y, height), b).into())
    };
    match input {
        Input::Move(p, _) => vec![pointer(p, *buttons)],
        Input::Button(p, b, down, ..) => {
            let mask = [1, 4, 2][b as usize];
            if down {
                *buttons |= mask
            } else {
                *buttons &= !mask
            }
            vec![pointer(p, *buttons)]
        }
        Input::Scroll(p, x, y, _) => {
            let mut result = Vec::new();
            for (delta, mask) in [(y, 8), (x, 32)] {
                if delta == 0 {
                    continue;
                }
                let wheel = if delta > 0 { mask } else { mask * 2 };
                for _ in 0..((delta.unsigned_abs() + 10) / 20).clamp(1, 8) {
                    result.push(pointer(p, *buttons | wheel));
                    result.push(pointer(p, *buttons));
                }
            }
            result
        }
        Input::Key(k, down, ..) if k.sym != 0 => vec![X11Event::KeyEvent((k.sym, down).into())],
        _ => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scroll_pulses_keep_pressed_buttons_and_clamp_screen_edges() {
        let p = Pointer { x: 1., y: 0. };
        let mut buttons = 0;
        let mut send = |event| {
            translate(event, (800, 600), &mut buttons)
                .into_iter()
                .map(|e| match e {
                    X11Event::PointerEvent(mouse) => {
                        assert_eq!((mouse.position_x, mouse.position_y), (799, 0));
                        mouse.bottons
                    }
                    _ => panic!("Expected a pointer event"),
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(send(Input::Button(p, 1, true, 1, 0)), [4]);
        assert_eq!(send(Input::Scroll(p, 0, -20, 0)), [20, 4]);
        assert_eq!(send(Input::Button(p, 1, false, 1, 0)), [0]);
    }
}
