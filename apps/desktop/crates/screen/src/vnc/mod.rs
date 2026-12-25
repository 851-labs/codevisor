mod frame;
mod input;
mod lease;
mod output;
mod quality;
mod refresh;
mod resize;
mod viewer;

use crate::{
    api::{Host, Reply},
    audio,
    session::{Command, InputQueue, Pictures, Updates},
};
use anyhow::{Context, Result, bail};
use futures::{SinkExt, StreamExt};
use rfb::{PixelFormat, VncConnector};
use serde_json::Value;
use std::{future::Ready, sync::Mutex};
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, watch},
    time,
};
use tokio_tungstenite::tungstenite::Message;

async fn negotiate(
    stream: impl AsyncRead + AsyncWrite + Send + Sync + Unpin + 'static,
    mode: viewer::Mode,
) -> Result<rfb::VncClient> {
    let mut connector = VncConnector::<_, Ready<Result<String, rfb::VncError>>>::new(stream)
        .allow_shared(true)
        .set_pixel_format(PixelFormat::bgra());
    for encoding in quality::encodings(mode.local_pointer()) {
        connector = connector.add_encoding(encoding);
    }
    Ok(connector.build()?.try_start().await?.finish()?)
}

fn sound_supported(mode: viewer::Mode, abilities: &[String]) -> bool {
    mode != viewer::Mode::Preview && abilities.iter().any(|item| item == "vnc-audio-v1")
}

pub async fn view(
    host: &Host,
    display: &str,
    reply: &Reply,
    commands: &mut InputQueue,
    updates: &Updates,
    pictures: Pictures,
) -> Result<()> {
    let mode = viewer::Mode::for_target(&host.target, reply.control_lease);
    let sound = sound_supported(mode, &reply.abilities).then(audio::Sink::default);
    let path = format!(
        "/v1/screen-sharing/vnc/socket?displayId={}",
        desktop_core::segment(display)
    );
    let socket = host.client.socket(&path).await?;
    let (mut sink, mut source) = socket.split();
    let (reader, mut writer) = tokio::io::duplex(256 * 1024);
    let (send, mut outbound) = output::Output::channel();
    let client = tokio::io::join(reader, send.clone());
    let (incoming, mut events) = mpsc::channel::<Value>(16);
    let traffic = Mutex::new(quality::Traffic::default());
    let read = async {
        loop {
            let started = time::Instant::now();
            let Some(packet) = source.next().await else {
                break;
            };
            match packet? {
                Message::Binary(bytes) => {
                    traffic
                        .lock()
                        .unwrap()
                        .received(bytes.len(), started.elapsed());
                    writer.write_all(&bytes).await?;
                }
                Message::Text(text)
                    if mode != viewer::Mode::Preview
                        && text.len() <= crate::clipboard::MESSAGE_LIMIT + 1024 =>
                {
                    if let Some(payload) = text.strip_prefix("audio:") {
                        if let Some(sound) = &sound {
                            sound.receive_encoded(payload);
                        }
                    } else if let Ok(value) = serde_json::from_str(&text) {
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
        while let Some(message) = outbound.next().await {
            sink.send(message).await?;
        }
        bail!("VNC closed.")
    };
    let session = async {
        let vnc = negotiate(client, mode).await?;
        let (changes, requested) = watch::channel(resize::Requested::default());
        let adjust = resize::apply(requested, &vnc, host, display, updates);
        tokio::pin!(adjust);
        let mut viewer = viewer::Viewer::new(&vnc, updates, send.clone(), mode, display, changes);
        traffic.lock().unwrap().snapshot(true);
        viewer.start().await?;
        let timer = time::sleep_until(viewer.next_tick());
        tokio::pin!(timer);
        loop {
            tokio::select! {
                result = &mut adjust => return result,
                event = vnc.recv_event() => viewer.frame(event?)?,
                _ = &mut timer => viewer.tick(&traffic, &pictures, time::Instant::now()).await?,
                Some(event) = events.recv() => viewer.message(event).await?,
                cmd = commands.recv(), if mode != viewer::Mode::Preview => match cmd.context("Viewer closed")? {
                    Command::Switch(id) => {
                        updates.send_modify(|s| s.switch_to(id));
                        return Ok(());
                    }
                    command => viewer.command(command).await?,
                },
            }
            let next = viewer.next_tick();
            if next != timer.deadline() {
                timer.as_mut().reset(next);
            }
        }
    };
    let desktop = async {
        tokio::select! {
            result = read => result,
            result = write => result,
            result = session => result,
        }
    };
    let Some(sound) = &sound else {
        return desktop.await;
    };
    tokio::pin!(desktop);
    tokio::select! {
        result = &mut desktop => result,
        _ = audio::run_vnc(send.clone(), sound, updates) => desktop.await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reopening_vnc_requires_new_permission_and_sends_nothing_while_silent() {
        let (updates, view) = watch::channel(Default::default());
        for _ in 0..2 {
            let (output, mut rx) = output::Output::channel();
            let sink = audio::Sink::default();
            let mut task = Box::pin(audio::run_vnc(output, &sink, &updates));
            assert!(futures::poll!(&mut task).is_pending());
            let control = view.borrow().sound.clone().unwrap();
            assert!(control.available());
            assert!(!control.settings().enabled);
            assert!(rx.try_recv().is_err());
            drop(task);
            assert!(rx.next().await.is_none());
            assert!(!control.available());
            control.apply(control.settings(), true, 70);
            assert!(!control.settings().enabled);
        }
    }

    #[test]
    fn sound_requires_an_interactive_desktop_and_the_exact_vnc_ability() {
        let advertised = ["unknown".to_owned(), "vnc-audio-v1".to_owned()];
        assert!(!sound_supported(viewer::Mode::Preview, &advertised));
        for mode in [viewer::Mode::Direct, viewer::Mode::Negotiated] {
            assert!(sound_supported(mode, &advertised));
            assert!(!sound_supported(mode, &[]));
            assert!(!sound_supported(mode, &["vnc-audio-v10".to_owned()]));
        }
    }
}
