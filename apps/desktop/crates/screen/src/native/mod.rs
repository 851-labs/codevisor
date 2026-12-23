mod control;
mod video;

use crate::{
    api::{Grant, Host, Reply},
    session::{Failure, InputQueue, Pictures, Updates, refusal},
};
use anyhow::{Context, Result, bail, ensure};
use codevisor_media::{MediaConfig, MediaSession, QuicTransport};
use codevisor_net::{
    ALPN_SCREEN, MessageKind, MessageStream, NetAddr, NetConfig, NetConnection, NetEndpoint,
    PathPolicy, RelaySpec,
};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::watch,
    time::{self, Instant},
};
use uuid::Uuid;

struct Owner<'a> {
    host: &'a Host,
    viewer: Uuid,
    session: Option<String>,
}

impl Drop for Owner<'_> {
    fn drop(&mut self) {
        let client = self.host.client.clone();
        let request = self
            .host
            .request("stop", self.viewer, self.session.as_deref());
        desktop_core::spawn(async move {
            let _ = time::timeout(
                Duration::from_secs(5),
                client.post::<Value>("/v1/screen-sharing", &request),
            )
            .await;
        });
    }
}

impl Owner<'_> {
    async fn start(&mut self, capabilities: Reply, open: bool, updates: &Updates) -> Result<Grant> {
        let mut challenge = capabilities
            .challenge
            .context("The host didn’t offer a screen sharing challenge.")?;
        let display = updates.borrow().selected.clone();
        for attempt in 0..3 {
            let request = self
                .host
                .start(self.viewer, &challenge, display.as_deref(), open)?;
            let mut reply = self.host.send(&request).await?;
            if reply.reason.as_deref() == Some("proof-rejected") && attempt < 2 {
                challenge = reply.challenge.context("The host rejected this viewer.")?;
                continue;
            }
            if reply.status != "connecting" {
                return Err(refusal(&reply));
            }
            self.session = reply.session.take();
            let grant = reply
                .media
                .take()
                .context("The host sent no video address.")?;
            ensure!(
                grant.endpoint_id == challenge.host_key,
                "The video address does not belong to the requested host."
            );
            ensure!(
                self.session.is_some() && !grant.token.is_empty() && grant.token.len() <= 256,
                "The host returned an invalid session."
            );
            announce(reply, updates);
            return Ok(grant);
        }
        bail!("The host rejected this viewer.")
    }

    async fn monitor(
        &self,
        mut choices: watch::Receiver<Option<String>>,
        updates: &Updates,
        media: &MediaSession,
    ) -> Result<()> {
        let mut last = Instant::now();
        let mut pending = None;
        loop {
            let delay = if pending.is_some() {
                Duration::from_millis(500)
            } else {
                Duration::from_secs(8)
            };
            tokio::select! {
                _=time::sleep(delay)=>{},
                Ok(())=choices.changed()=>{
                    pending=choices.borrow_and_update().clone().map(|id|(id,Instant::now()));
                    updates.send_modify(|s|s.switching=pending.as_ref().map(|(id,_)|id.clone()));
                }
            }
            let mut body = self
                .host
                .request("heartbeat", self.viewer, self.session.as_deref());
            if let Some((id, _)) = &pending {
                body["displayId"] = json!(id);
            }
            let response = time::timeout(Duration::from_secs(5), self.host.send(&body)).await;
            let Ok(Ok(reply)) = response else {
                ensure!(
                    last.elapsed() < Duration::from_secs(20),
                    "Lost contact with the host."
                );
                continue;
            };
            last = Instant::now();
            if !matches!(reply.status.as_str(), "viewing" | "connecting") {
                return Err(refusal(&reply));
            }
            if reply.reason.as_deref() == Some("display-switching")
                && pending
                    .as_ref()
                    .is_some_and(|(_, at)| at.elapsed() < Duration::from_secs(15))
            {
                continue;
            }
            pending = None;
            announce(reply, updates);
            let stats = media.stats();
            let direct = media
                .transport()
                .connection()
                .paths()
                .iter()
                .any(|p| p.selected && !p.is_relay);
            updates.send_modify(|s| {
                s.details = format!(
                    "{} · {:.0} ms · {} tiles received · {} recovered",
                    if direct { "Direct" } else { "Relay" },
                    stats.rtt.as_secs_f64() * 1000.,
                    stats.frames_received,
                    stats.fec_recoveries
                )
            });
        }
    }
}

fn announce(reply: Reply, updates: &Updates) {
    updates.send_modify(|s| {
        s.switching = None;
        if let Some(display) = reply.display {
            s.selected = Some(display.id);
        }
        if !reply.displays.is_empty() {
            s.displays = reply.displays.into();
        }
        s.notice = reply.message;
    });
}

pub async fn view(
    host: &Host,
    capabilities: Reply,
    open: bool,
    commands: &mut InputQueue,
    updates: &Updates,
    pictures: Pictures,
) -> Result<()> {
    if !capabilities.engines.iter().any(|e| e == "v2")
        || !capabilities.abilities.iter().any(|a| a == "app-sessions")
    {
        return Err(Failure {
            message: "Update Codevisor on the host to share its screen.".into(),
            action: None,
        }
        .into());
    }
    let mut owner = Owner {
        host,
        viewer: Uuid::new_v4(),
        session: None,
    };
    let grant = owner.start(capabilities, open, updates).await?;
    let relays = grant
        .relay_url
        .iter()
        .map(|url| RelaySpec {
            url: url.clone(),
            quic_port: None,
        })
        .collect();
    let endpoint = NetEndpoint::bind(NetConfig {
        secret_key: host.identity.secret(),
        bind_addrs: vec![],
        trust_anchors_pem: vec![],
        relays,
        path_policy: PathPolicy::Auto,
        alpns: vec![],
    })
    .await?;
    let addr = NetAddr {
        endpoint_id: grant.endpoint_id,
        relay_url: grant.relay_url,
        direct_addrs: grant.direct_addrs,
    };
    let connection = endpoint.connect(&addr, ALPN_SCREEN).await?;
    let channels = open_channels(&connection, &grant.token, host.target.is_some()).await?;
    updates.send_modify(|s| s.step = "Waiting for the screen…");
    let media = MediaSession::new(
        QuicTransport::new(connection.clone()),
        MediaConfig::default(),
    );
    let (switch, choices) = watch::channel(None);
    let result = tokio::select! {
        result=owner.monitor(choices,updates,&media)=>result,
        result=control::run(channels,commands,updates,switch,host.target.is_some(),&media)=>result,
        result=video::receive(&media,pictures,updates)=>result,
        _=connection.closed()=>Err(anyhow::anyhow!("The video connection closed.")),
    };
    connection.close(0, "viewer closed");
    result
}

const CONTROL: u8 = 1;
const CLIPBOARD: u8 = 2;
const DISPLAY: u8 = 4;
const SIMULATOR: u8 = 8;
type Channels = std::collections::HashMap<u8, Arc<MessageStream>>;
async fn open_channels(
    connection: &NetConnection,
    token: &str,
    simulator: bool,
) -> Result<Channels> {
    let control = connection.open_message_stream().await?;
    let mut hello = vec![CONTROL];
    hello.extend(token.as_bytes());
    control.send(MessageKind::Binary, &hello).await?;
    let verdict = control
        .recv()
        .await?
        .context("Host closed the video handshake.")?;
    ensure!(
        verdict.payload.first() == Some(&1),
        "Host refused the video connection."
    );
    let mut channels = Channels::from([(CONTROL, Arc::new(control))]);
    let kinds: &[u8] = if simulator {
        &[SIMULATOR]
    } else {
        &[CLIPBOARD, 3, DISPLAY, 5]
    };
    for &kind in kinds {
        let stream = connection.open_message_stream().await?;
        stream.send(MessageKind::Binary, &[kind]).await?;
        if kind == 3 {
            send(
                &stream,
                json!({"viewer":{"sharing":false,"richContent":false}}),
            )
            .await?;
        }
        if kind == 5 {
            send(&stream, json!({"viewer":{"highDynamicRange":false}})).await?;
        }
        channels.insert(kind, Arc::new(stream));
    }
    Ok(channels)
}
async fn send(channel: &MessageStream, message: Value) -> Result<()> {
    let payload = serde_json::to_vec(&json!({"version":1,"message":message}))?;
    channel.send(MessageKind::Binary, &payload).await
}
