mod assembly;
pub(crate) mod audio;
mod control;
mod display;
mod timing;
mod video;

use crate::{
    api::{Grant, Host, Reply, Target},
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

const SWITCH_TIMEOUT: Duration = Duration::from_secs(15);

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
            self.host.target.announce(reply, updates)?;
            return Ok(grant);
        }
        bail!("The host rejected this viewer.")
    }

    async fn monitor(
        &self,
        mut choices: watch::Receiver<Option<Instant>>,
        updates: &Updates,
    ) -> Result<()> {
        let mut last = Instant::now();
        let mut deadline = updates
            .borrow()
            .pending()
            .map(|_| Instant::now() + SWITCH_TIMEOUT);
        loop {
            let interval = heartbeat(&self.host.target, deadline.is_some());
            let next = Instant::now() + interval;
            tokio::select! {
                biased;
                Ok(()) = choices.changed() => deadline = *choices.borrow_and_update(),
                _ = time::sleep_until(deadline.unwrap_or(next).min(next)) => {},
            }
            if deadline.is_some_and(|end| Instant::now() >= end) {
                updates.send_modify(crate::session::Snapshot::expire_switch);
                deadline = None;
                continue;
            }
            let mut body = self
                .host
                .request("heartbeat", self.viewer, self.session.as_deref());
            if self.host.target.is_desktop()
                && let Some(id) = updates.borrow().pending()
            {
                body["displayId"] = json!(id);
            }
            let until = Instant::now() + Duration::from_secs(5);
            let response =
                time::timeout_at(deadline.unwrap_or(until).min(until), self.host.send(&body)).await;
            if choices.has_changed().unwrap_or(false) {
                continue;
            }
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
            self.host.target.announce(reply, updates)?;
            if updates.borrow().pending().is_none() {
                deadline = None;
            }
        }
    }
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
        || (host.target.is_desktop()
            && !capabilities.abilities.iter().any(|a| a == "display-switch"))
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
    let channels = open_channels(&connection, &grant.token, &host.target).await?;
    updates.send_modify(|s| s.step = "Waiting for the screen…");
    let media = MediaSession::new(
        QuicTransport::new(connection.clone()),
        MediaConfig::default(),
    );
    let (switch, choices) = watch::channel(None);
    let (rotate, orientation) = watch::channel(0);
    let sound = audio::Sink::default();
    let control = async {
        if host.target.is_preview() {
            while channels[&CONTROL].recv().await?.is_some() {}
            bail!("Host closed the video channel.")
        }
        let simulator = matches!(host.target, Target::Simulator(_));
        control::run(channels, commands, updates, switch, simulator, rotate).await
    };
    let viewer = async {
        tokio::select! {
            result = owner.monitor(choices, updates) => result,
            result = control => result,
            result = video::receive(&media, pictures, updates, orientation, &sound) => result,
            _ = connection.closed() => Err(anyhow::anyhow!("The video connection closed.")),
        }
    };
    tokio::pin!(viewer);
    let result = tokio::select! {
        result = &mut viewer => result,
        _ = audio::run(&connection, &sound, updates), if host.target.is_desktop() => viewer.await,
    };
    connection.close(0, "viewer closed");
    result
}

const CONTROL: u8 = 1;
const CLIPBOARD: u8 = 2;
const CLIPBOARD_SHARING: u8 = 3;
const DISPLAY: u8 = 4;
const CURSOR: u8 = 6;
const SIMULATOR: u8 = 8;
type Channels = std::collections::HashMap<u8, Arc<MessageStream>>;

fn heartbeat(target: &Target, switching: bool) -> Duration {
    match target {
        Target::ComputerUse(_) => crate::preview::HEARTBEAT,
        Target::Desktop if switching => Duration::from_millis(500),
        _ => Duration::from_secs(8),
    }
}

fn auxiliary_channels(target: &Target) -> &'static [u8] {
    match target {
        Target::Desktop => &[CLIPBOARD, CLIPBOARD_SHARING, DISPLAY, 5, CURSOR],
        Target::Simulator(_) => &[SIMULATOR],
        Target::ComputerUse(_) => &[],
    }
}

async fn open_channels(
    connection: &NetConnection,
    token: &str,
    target: &Target,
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
    for &kind in auxiliary_channels(target) {
        let stream = connection.open_message_stream().await?;
        stream.send(MessageKind::Binary, &[kind]).await?;
        if kind == CLIPBOARD_SHARING {
            send(&stream, clipboard_mode(false)).await?;
        }
        if kind == 5 {
            send(&stream, json!({"viewer":{"highDynamicRange":false}})).await?;
        }
        if kind == CURSOR {
            send(&stream, json!({"subscribe":{}})).await?;
        }
        channels.insert(kind, Arc::new(stream));
    }
    Ok(channels)
}

fn clipboard_mode(sharing: bool) -> Value {
    json!({"viewer":{"sharing":sharing,"richContent":false}})
}

async fn send(channel: &MessageStream, message: Value) -> Result<()> {
    let payload = serde_json::to_vec(&json!({"version":1,"message":message}))?;
    time::timeout(
        Duration::from_secs(5),
        channel.send(MessageKind::Binary, &payload),
    )
    .await
    .context("The control channel stopped responding.")?
}
