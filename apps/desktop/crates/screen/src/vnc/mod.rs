mod frame;
mod input;
mod lease;
mod output;
mod quality;
mod resize;
mod viewer;

use crate::{
    api::Host,
    session::{Command, InputQueue, Pictures, Updates},
};
use anyhow::{Context, Result, bail};
use futures::{SinkExt, StreamExt};
use rfb::{PixelFormat, VncConnector};
use serde_json::Value;
use std::{future::Ready, sync::Mutex, time::Duration};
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

pub async fn view(
    host: &Host,
    display: &str,
    lease: bool,
    commands: &mut InputQueue,
    updates: &Updates,
    pictures: Pictures,
) -> Result<()> {
    let mode = viewer::Mode::for_target(&host.target, lease);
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
        let mut viewer = viewer::Viewer::new(&vnc, updates, send, mode, display, changes);
        traffic.lock().unwrap().snapshot(true);
        viewer.start().await?;
        let mut refresh = time::interval(Duration::from_millis(33));
        refresh.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                result = &mut adjust => return result,
                event = vnc.recv_event() => viewer.frame(event?)?,
                _ = refresh.tick() => viewer.tick(&traffic, &pictures).await?,
                Some(event) = events.recv() => viewer.message(event).await?,
                cmd = commands.recv(), if mode != viewer::Mode::Preview => match cmd.context("Viewer closed")? {
                    Command::Switch(id) => {
                        updates.send_modify(|s| s.switch_to(id));
                        return Ok(());
                    }
                    command => viewer.command(command).await?,
                },
            }
        }
    };
    tokio::select! {
        result = read => result,
        result = write => result,
        result = session => result,
    }
}
