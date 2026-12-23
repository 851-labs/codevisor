//! Local protocol exchange over two loopback-only codevisor-net endpoints.
use super::*;
use aws_lc_rs::{
    aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey},
    agreement::{UnparsedPublicKey, agree},
    hkdf::{HKDF_SHA256, Salt},
};
use codevisor_net::{ALPN_CHANNELS, MessageKind, MessageStream, NetConnection};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};

mod proxy;

const PIN: &str = "VxR2nRFr92Q2rnS8eT0sMK0ZA8WaxSc4BcfiaYtBDDY";

async fn local(seed: [u8; 32]) -> Result<NetEndpoint> {
    NetEndpoint::bind(NetConfig {
        secret_key: seed,
        relays: vec![],
        trust_anchors_pem: vec![],
        bind_addrs: vec!["127.0.0.1:0".into()],
        path_policy: PathPolicy::DirectOnly,
        alpns: vec![ALPN_CHANNELS.to_vec()],
    })
    .await
}

#[tokio::test]
async fn authenticated_loopback_http_and_socket() -> Result<()> {
    timeout(Duration::from_secs(30), exchange()).await?
}

async fn endpoints() -> Result<(Arc<Relay>, NetEndpoint, Machine)> {
    let device = Device::new("app", "Desktop", &(1..=32).collect::<Vec<_>>())?;
    assert_eq!(
        device.endpoint_id(),
        "a44488243af9c8ed5684ab02e4b67310534eac4e77fed9a242a869d1afdcfeb1"
    );
    let endpoint = local(*device.seed).await?;
    let relay = Arc::new(Relay {
        device: Arc::new(device),
        endpoint,
        relays: vec![],
        direct: true,
    });
    let machine = local([42; 32]).await?;
    let addr = machine.addr();
    let roster = serde_json::from_value(json!({
        "deviceId":"machine","serverId":"server","online":true,"publicKey":PIN,
        "tunnel":{"endpointId":addr.endpoint_id,"directAddrs":addr.direct_addrs}
    }))?;
    Ok((relay, machine, roster))
}

async fn exchange() -> Result<()> {
    let (relay, machine, roster) = endpoints().await?;
    let client = async {
        let bridge = relay.connect(roster, PIN).await?;
        let http = reqwest::Client::builder().no_proxy().build()?;
        let url = format!("{}/v1/items?q=a%2Bb", bridge.base_url());
        for request in [
            http.get(&url),
            http.get(&url).bearer_auth("wrong"),
            http.get(&url)
                .bearer_auth(bridge.token())
                .header("origin", "https://example.invalid"),
            http.get(&url)
                .bearer_auth(bridge.token())
                .header("host", "other.invalid"),
        ] {
            assert_eq!(request.send().await?.status(), 403);
        }
        let response = http
            .post(&url)
            .bearer_auth(bridge.token())
            .header("content-type", "text/plain")
            .body("hello")
            .send()
            .await?;
        assert_eq!(response.status(), 201);
        assert_eq!(response.headers()["x-example"], "yes");
        assert_eq!(response.text().await?, "world");
        let mut request = format!("{}/v1/events", bridge.base_url().replace("http:", "ws:"))
            .into_client_request()?;
        let rejected = connect_async(request.clone()).await;
        assert!(
            matches!(rejected, Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status()==403)
        );
        request.headers_mut().insert(
            "authorization",
            format!("Bearer {}", bridge.token()).parse()?,
        );
        let (mut socket, _) = connect_async(request).await?;
        socket.send(Message::text("go")).await?;
        assert_eq!(
            socket.next().await.unwrap()?,
            Message::binary(vec![1, 2, 3, 4])
        );
        bridge.shutdown().await;
        assert!(http.get(url).send().await.is_err());
        assert!(!matches!(
            socket.next().await,
            Some(Ok(Message::Text(_) | Message::Binary(_)))
        ));
        anyhow::Ok(())
    };
    let peer = async {
        let (conn, stream) = welcome(&machine, &relay).await?;
        let (post, params) = Exchange::accept(&stream, "http").await?;
        assert_eq!(params["path"], "/v1/items?q=a%2Bb");
        assert_eq!(params["method"], "POST");
        let headers = params["headers"].as_object().unwrap();
        assert!(!headers.contains_key("authorization"));
        assert!(!headers.contains_key("host"));
        assert_eq!(headers["content-type"], "text/plain");
        assert_eq!(
            post.request(2).await?,
            json!({"kind":"chunk","data":"aGVsbG8"})
        );
        assert_eq!(post.request(3).await?, json!({"kind":"end"}));
        post.reply(
            &[
                json!({"kind":"head","status":201,"headers":{"x-example":"yes"}}),
                json!({"kind":"chunk","data":"d29ybGQ"}),
                json!({"kind":"end"}),
            ],
            true,
        )
        .await?;
        let (ws, params) = Exchange::accept(&stream, "ws").await?;
        assert_eq!(params, json!({"path":"/v1/events"}));
        assert_eq!(ws.request(2).await?, json!({"kind":"text","data":"go"}));
        ws.reply(
            &[
                json!({"kind":"part","data":"AQI"}),
                json!({"kind":"binary-end","data":"AwQ"}),
            ],
            false,
        )
        .await?;
        conn.closed().await;
        anyhow::Ok(())
    };
    tokio::try_join!(client, peer)?;
    machine.close().await;
    relay.shutdown().await;
    Ok(())
}

async fn welcome(machine: &NetEndpoint, relay: &Relay) -> Result<(NetConnection, MessageStream)> {
    let conn = machine.accept().await?.unwrap();
    assert_eq!(conn.remote_id(), relay.device.endpoint_id());
    let stream = conn.accept_message_stream().await?;
    let hello = stream.recv().await?.unwrap();
    assert_eq!(hello.kind, MessageKind::Text);
    let hello: Value = serde_json::from_slice(&hello.payload)?;
    assert_eq!(
        hello["device"]["publicKey"],
        "B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw"
    );
    assert_eq!(hello["device"]["deviceId"], "app");
    assert_eq!(hello["protocol"], 2);
    stream
        .send(
            MessageKind::Text,
            br#"{"t":"welcome","protocol":2,"connectionId":"test"}"#,
        )
        .await?;
    let (probe, params) = Exchange::accept(&stream, "http").await?;
    assert_eq!(params["path"], "/v1/info");
    assert_eq!(probe.request(2).await?, json!({"kind":"end"}));
    probe
        .reply(
            &[
                json!({"kind":"head","status":200}),
                json!({"kind":"chunk","data":B64.encode(br#"{"id":"server","cloudDeviceId":"machine"}"#)}),
                json!({"kind":"end"}),
            ],
            true,
        )
        .await?;
    Ok((conn, stream))
}

struct Exchange<'a> {
    id: String,
    key: LessSafeKey,
    stream: &'a MessageStream,
}

async fn frames(stream: &MessageStream) -> Result<Vec<(Value, Vec<u8>)>> {
    let msg = stream.recv().await?.context("Unexpected disconnect")?;
    assert_eq!(msg.kind, MessageKind::Binary);
    let mut frames = vec![];
    wire::decode(&msg.payload, |header, payload| {
        assert_eq!(header.machine_id, "machine");
        frames.push((serde_json::to_value(header.frame)?, payload.to_vec()));
        Ok(())
    })?;
    Ok(frames)
}

impl<'a> Exchange<'a> {
    async fn accept(stream: &'a MessageStream, kind: &str) -> Result<(Self, Value)> {
        let (channel, params) = Self::open(stream, kind).await?;
        channel.grant(0, 1048576).await?;
        Ok((channel, params))
    }

    async fn open(stream: &'a MessageStream, kind: &str) -> Result<(Self, Value)> {
        let frames = frames(stream).await?;
        let (open, payload) = &frames[0];
        assert_eq!(open["t"], "open");
        assert_eq!(open["seq"], 0);
        let id = open["channelId"].as_str().unwrap().to_owned();
        assert_eq!(
            frames[1].0,
            json!({"t":"credit","channelId":id,"seq":1,"bytes":1048576})
        );
        let ephemeral = B64.decode(open["ephemeralKey"].as_str().unwrap())?;
        let secret = PrivateKey::from_private_key(&X25519, &(101..=132).collect::<Vec<_>>())?;
        let mut ikm = vec![];
        for key in [
            &ephemeral,
            &B64.decode("B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9_AsrhtHHw")?,
        ] {
            agree(
                &secret,
                UnparsedPublicKey::new(&X25519, key),
                anyhow::anyhow!("agreement"),
                |bytes| {
                    ikm.extend_from_slice(bytes);
                    Ok(())
                },
            )?;
        }
        let mut key = [0; 32];
        Salt::new(HKDF_SHA256, &ephemeral)
            .extract(&ikm)
            .expand(&[b"codevisor-cloud-channel-v1"], HKDF_SHA256)?
            .fill(&mut key)?;
        let key = LessSafeKey::new(UnboundKey::new(&CHACHA20_POLY1305, &key)?);
        let channel = Self { id, key, stream };
        let open = channel.decrypt(0, payload.clone())?;
        assert_eq!(open["channelType"], kind);
        assert_eq!(open["flowControl"], true);
        assert_eq!(open["compress"], kind != "byte-stream");
        Ok((channel, open["params"].clone()))
    }

    async fn grant(&self, seq: u64, bytes: usize) -> Result<()> {
        let mut msg = vec![];
        wire::append(
            &mut msg,
            "machine",
            &self.id,
            seq,
            wire::Kind::Credit { bytes },
            &[],
        )?;
        self.stream.send(MessageKind::Binary, &msg).await
    }

    async fn request(&self, seq: u64) -> Result<Value> {
        let (header, payload) = frames(self.stream).await?.remove(0);
        assert_eq!(header, json!({"t":"data","seq":seq,"channelId":self.id}));
        self.decrypt(seq, payload)
    }

    fn plaintext(&self, seq: u64, mut data: Vec<u8>) -> Result<Vec<u8>> {
        let aad = format!("{}|opener-to-responder|{seq}", self.id);
        let plain =
            self.key
                .open_in_place(test_nonce(1, seq), Aad::from(aad.as_bytes()), &mut data)?;
        Ok(plain.to_vec())
    }

    fn decrypt(&self, seq: u64, data: Vec<u8>) -> Result<Value> {
        let plain = self.plaintext(seq, data)?;
        if seq == 0 {
            return Ok(serde_json::from_slice(&plain)?);
        }
        assert_eq!(plain[0], 0);
        Ok(serde_json::from_slice(&plain[1..])?)
    }

    fn append_data(&self, msg: &mut Vec<u8>, seq: u64, mut data: Vec<u8>) -> Result<()> {
        let aad = format!("{}|responder-to-opener|{seq}", self.id);
        self.key.seal_in_place_append_tag(
            test_nonce(2, seq),
            Aad::from(aad.as_bytes()),
            &mut data,
        )?;
        wire::append(msg, "machine", &self.id, seq, wire::Kind::Data, &data)
    }

    async fn reply(&self, values: &[Value], close: bool) -> Result<()> {
        let mut msg = vec![];
        for (i, value) in values.iter().enumerate() {
            let seq = i as u64 + 1;
            let mut data = vec![0];
            serde_json::to_writer(&mut data, value)?;
            self.append_data(&mut msg, seq, data)?;
        }
        if close {
            wire::append(
                &mut msg,
                "machine",
                &self.id,
                values.len() as u64 + 1,
                wire::Kind::Close {
                    reason: "done".into(),
                },
                &[],
            )?;
        }
        self.stream.send(MessageKind::Binary, &msg).await
    }
}

fn test_nonce(direction: u8, seq: u64) -> Nonce {
    let mut bytes = [0; 12];
    bytes[0] = direction;
    bytes[4..].copy_from_slice(&seq.to_be_bytes());
    Nonce::assume_unique_for_key(bytes)
}
