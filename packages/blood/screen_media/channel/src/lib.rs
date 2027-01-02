//! Native end of the Blood viewer. Each worker owns one endpoint and a bounded
//! inbox. Server requests and the desktop lifecycle stay on the Blood side.
use anyhow::{ensure, Context, Result};
use codevisor_media::{DatagramKind, Event, MediaConfig, MediaSession, QuicTransport};
use codevisor_net::{
    generate_secret_key, MessageKind, MessageStream, NetAddr, NetConfig, NetConnection,
    NetEndpoint, PathPolicy, ALPN_SCREEN,
};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};
use network::Network;
use std::{sync::Arc, time::Duration};
use tokio::{sync::mpsc, time::timeout};

fn config() -> NetConfig {
    NetConfig {
        secret_key: [0; 32],
        relays: vec![],
        trust_anchors_pem: vec![],
        bind_addrs: vec![],
        path_policy: PathPolicy::Auto,
        alpns: vec![ALPN_SCREEN.to_vec()],
    }
}

fn app(network: &Network) -> Value {
    json!({"key":hex::encode(network.key.verifying_key().as_bytes()),"name":computer::name()})
}

fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v[name].as_str().context("missing string")
}

fn start(network: &Network, addr: &NetAddr, args: &Value) -> Result<Value> {
    let host = field(args, "hostKey")?;
    let nonce = field(args, "nonce")?;
    let viewer = field(args, "viewerId")?;
    let display = field(args, "displayId")?;
    let intent = args["intent"].as_str().unwrap_or("open");
    ensure!(matches!(intent, "open" | "attach"));
    let chroma = args["chroma"].as_str().unwrap_or("420");
    ensure!(matches!(chroma, "420" | "444"));
    ensure!([host, nonce].iter().all(|s| s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())));
    ensure!(viewer.len() == 36 && viewer.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'));
    ensure!(!display
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')));
    let app = app(network);
    let message = [
        "codevisor.screen-sharing.start.v1",
        "start",
        host,
        nonce,
        field(&app, "key")?,
        &viewer.to_lowercase(),
        intent,
        display,
    ]
    .join("\n");
    let signature = hex::encode(network.key.sign(message.as_bytes()).to_bytes());
    let mut body = json!({"version":1,"operation":"start","workspaceId":viewer,"paneId":viewer,"viewerId":viewer,
        "app":app,"engine":"v2","chroma":chroma,"intent":intent,"proof":{"nonce":nonce,"signature":signature},
        "media":{"endpointId":addr.endpoint_id,"directAddrs":addr.direct_addrs,"relayUrl":addr.relay_url}});
    if let Some(decoders) = args.get("videoDecoders") {
        body["videoDecoders"] = decoders.clone();
    }
    if addr.relay_url.is_none() {
        body["media"].as_object_mut().unwrap().remove("relayUrl");
    }
    ensure!(body["app"]["key"] == body["media"]["endpointId"]);
    if !display.is_empty() {
        body["displayId"] = json!(display);
    }
    Ok(body)
}

struct Session {
    connection: NetConnection,
    /// An endpoint ends the connections that it made.
    _network: Arc<Network>,
    streams: Vec<Arc<MessageStream>>,
    media: Arc<MediaSession>,
    /// What came in, until a feed takes it to wait for it on a thread of its own.
    inbox: Option<mpsc::Receiver<Vec<u8>>>,
    readers: tokio::task::JoinSet<()>,
    audio: audio::Player,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.readers.abort_all();
        self.media.close();
        self.connection.close(0, "Viewer closed");
    }
}

async fn connect(network: &Arc<Network>, host: &str, grant: &Value) -> Result<Session> {
    let id = field(grant, "endpointId")?;
    ensure!(id.eq_ignore_ascii_case(host) && id != network.endpoint.endpoint_id());
    let token = field(grant, "token")?;
    ensure!(!token.is_empty() && token.len() <= 256);
    let addr = NetAddr {
        endpoint_id: id.into(),
        relay_url: grant["relayUrl"].as_str().map(String::from),
        direct_addrs: serde_json::from_value(grant["directAddrs"].clone())?,
    };
    let connection = network.endpoint.connect(&addr, ALPN_SCREEN).await?;
    ensure!(connection.remote_id().eq_ignore_ascii_case(host));
    let control = connection.open_message_stream().await?;
    let mut hello = vec![1];
    hello.extend_from_slice(token.as_bytes());
    control.send(MessageKind::Binary, &hello).await?;
    let verdict = control.recv().await?.context("no verdict")?;
    ensure!(verdict.payload.first() == Some(&1), "Host refused viewing");
    let mut streams = vec![Arc::new(control)];
    for kind in 2..=8 {
        let stream = connection.open_message_stream().await?;
        stream.send(MessageKind::Binary, &[kind]).await?;
        streams.push(Arc::new(stream));
    }
    let media = Arc::new(MediaSession::new(
        QuicTransport::new(connection.clone()),
        MediaConfig::default(),
    ));
    let (tx, inbox) = mpsc::channel(16);
    let audio = audio::Player::new(tx.clone())?;
    let mut readers = tokio::task::JoinSet::new();
    for (index, stream) in streams.iter().cloned().enumerate() {
        let tx = tx.clone();
        let sound = audio.clone();
        readers.spawn(async move {
            while let Ok(Some(message)) = stream.recv().await {
                if index == 5 {
                    if let Ok(shape) = cursor::shape(&message.payload) {
                        if tx.send(shape).await.is_err() {
                            return;
                        }
                    }
                    continue;
                }
                if index == 6 {
                    sound.receive(&message.payload);
                    continue;
                }
                if index == 7 && message.payload.len() > 4096 {
                    continue;
                }
                let mut packet = vec![index as u8 + 1];
                packet.extend_from_slice(&message.payload);
                if tx.send(packet).await.is_err() {
                    return;
                }
            }
            if index == 0 {
                let _ = tx.send(vec![0]).await;
            }
        });
    }
    let receiver = media.clone();
    let sound = audio.clone();
    readers.spawn(async move {
        while let Some(event) = receiver.next_event().await {
            let packet = match event {
                Event::Frame(f) if f.stream < 8 && f.meta.len() <= 255 => {
                    let mut data = vec![
                        9,
                        f.stream,
                        f.keyframe as u8,
                        f.refresh as u8,
                        f.meta.len() as u8,
                        f.ltr_token.is_some() as u8,
                    ];
                    data.extend_from_slice(&f.ltr_token.unwrap_or_default().to_be_bytes());
                    data.extend(f.meta);
                    data.extend_from_slice(&f.data);
                    data
                }
                Event::FrameSkipped { stream, .. } => vec![10, stream],
                Event::Datagram {
                    kind: DatagramKind::Audio,
                    payload,
                } => {
                    sound.receive(&payload);
                    continue;
                }
                // Pointer position comes from the local hand. The ordered
                // cursor stream supplies shape changes independently.
                Event::Datagram {
                    kind: DatagramKind::Cursor,
                    ..
                } => continue,
                _ => continue,
            };
            if tx.send(packet).await.is_err() {
                return;
            }
        }
        let _ = tx.send(vec![0]).await;
    });
    let session = Session {
        connection,
        _network: network.clone(),
        streams,
        media,
        inbox: Some(inbox),
        readers,
        audio,
    };
    session
        .send(6, br#"{"version":1,"message":{"subscribe":{}}}"#)
        .await?;
    session.send(7, &[1, 0]).await?;
    Ok(session)
}

impl Session {
    async fn send(&self, kind: u8, payload: &[u8]) -> Result<()> {
        ensure!((1..=8).contains(&kind) && (kind != 8 || payload.len() <= 4096));
        self.streams[kind as usize - 1]
            .send(MessageKind::Binary, payload)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn loopback() -> Result<()> {
        timeout(Duration::from_secs(8),async {
            let host=network::local().await?;
            let viewer=network::local().await?;
            let addr=host.endpoint.addr();
            let here=viewer.address().await;
            let offer=start(&viewer,&here,&json!({"hostKey":addr.endpoint_id,"nonce":"a".repeat(64),
                "viewerId":"12345678-1234-1234-1234-123456789abc","displayId":""}))?;
            ensure!(offer.get("videoDecoders").is_none());
            let decoders=json!({"hardware":[],"software":["h264"]});
            let negotiated=start(&viewer,&here,&json!({"hostKey":addr.endpoint_id,"nonce":"a".repeat(64),
                "viewerId":"12345678-1234-1234-1234-123456789abc","displayId":"","intent":"attach","chroma":"444","videoDecoders":decoders}))?;
            ensure!(negotiated["videoDecoders"]==decoders && negotiated["intent"]=="attach");
            ensure!(offer["media"]["endpointId"]==offer["app"]["key"]);
            ensure!(offer["media"].get("relayUrl").is_none());
            let grant=json!({"endpointId":addr.endpoint_id,"directAddrs":addr.direct_addrs,"token":"scratch"});
            ensure!(connect(&viewer,"unrelated",&grant).await.is_err());
            let visitor=network::expect(&viewer.endpoint.endpoint_id(),"scratch");
            let receive=async {
                let network::Visitor{connection:peer,control,hello}=visitor.await?;
                ensure!(hello==b"\x01scratch");
                control.send(MessageKind::Binary,&[1]).await?;
                let mut channels=vec![control];
                for kind in 2..=8 {
                    let stream=peer.accept_message_stream().await?;
                    ensure!(stream.recv().await?.unwrap().payload==[kind]);
                    channels.push(stream);
                }
                ensure!(channels[6].recv().await?.unwrap().payload==[1,0]);
                channels[7].send(MessageKind::Binary,&[42;4096]).await?;
                channels[3].send(MessageKind::Binary,b"ready").await?;
                Ok::<_,anyhow::Error>((peer,channels))
            };
            let (_host,mut session)=tokio::try_join!(receive,connect(&viewer,&addr.endpoint_id,&grant))?;
            ensure!(offer["chroma"]=="420" && negotiated["chroma"]=="444");
            let mut inbox=session.inbox.take().context("inbox")?;
            let mut messages=vec![inbox.recv().await.unwrap(),inbox.recv().await.unwrap()];
            messages.sort();
            ensure!(messages[0]==b"\x04ready" && messages[1][0]==8 && messages[1][1..]==[42;4096]);
            ensure!(session.send(8,&[1;4097]).await.is_err());
            session.send(8,&[2;4096]).await?;
            ensure!(_host.1[7].recv().await?.unwrap().payload==[2;4096]);
            Ok(())
        }).await?
    }
}

mod audio;
#[cfg(unix)]
mod direct;
mod bridge;
mod computer;
mod cursor;
mod host;
mod network;
#[cfg(test)]
mod relay_tests;
mod voice;
