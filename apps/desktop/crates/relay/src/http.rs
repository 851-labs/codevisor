use crate::{
    Peer,
    channel::{Channel, Session},
};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use futures_util::{Stream, TryStreamExt, stream};
use http_body_util::{BodyExt, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Request, Response,
    body::{Bytes, Frame, Incoming},
    header::{HeaderName, HeaderValue},
};
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashMap, sync::Arc};

pub type Body = UnsyncBoxBody<Bytes, anyhow::Error>;
const CHUNK: usize = 262144;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Reply {
    Head {
        status: u16,
        #[serde(default)]
        headers: HashMap<String, String>,
    },
    Chunk {
        data: String,
    },
    End,
}

pub async fn probe(session: &Arc<Session>, peer: &Peer) -> Result<()> {
    let mut channel = session
        .open(
            "http",
            json!({"method":"GET","path":"/v1/info","headers":{}}),
        )
        .await?;
    end(&channel).await?;
    let Reply::Head { status, .. } = channel.next().await? else {
        bail!("Expected machine response")
    };
    ensure!(
        (200..300).contains(&status),
        "Machine rejected verification"
    );
    verify_identity(&peer.id, peer.server_id.as_deref(), chunks(channel)).await
}

const MAX_INFO_BYTES: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MachineInfo {
    id: String,
    cloud_device_id: String,
}

async fn verify_identity(
    device_id: &str,
    server_id: Option<&str>,
    chunks: impl Stream<Item = Result<Bytes>>,
) -> Result<()> {
    tokio::pin!(chunks);
    let mut body = Vec::new();
    while let Some(chunk) = chunks.try_next().await? {
        ensure!(
            body.len() + chunk.len() <= MAX_INFO_BYTES,
            "Oversized machine info"
        );
        body.extend_from_slice(&chunk);
    }
    let info: MachineInfo = serde_json::from_slice(&body)?;
    ensure!(info.cloud_device_id == device_id, "Wrong Cloud device");
    ensure!(
        !info.id.trim().is_empty() && server_id.is_none_or(|id| info.id == id),
        "Wrong Codevisor server"
    );
    Ok(())
}

pub async fn forward(session: &Arc<Session>, request: Request<Incoming>) -> Result<Response<Body>> {
    let (parts, mut body) = request.into_parts();
    let mut headers = HashMap::new();
    for (name, value) in &parts.headers {
        if permitted(name.as_str()) {
            headers.insert(name.as_str(), value.to_str()?);
        }
    }
    let params =
        json!({"method":parts.method.as_str(),"path":parts.uri.to_string(),"headers":headers});
    let mut channel = session.open("http", params).await?;
    while let Some(frame) = body.frame().await {
        if let Ok(bytes) = frame?.into_data() {
            for part in bytes.chunks(CHUNK) {
                channel
                    .tx
                    .send(&json!({"kind":"chunk","data":B64.encode(part)}))
                    .await?;
            }
        }
    }
    end(&channel).await?;
    let Reply::Head { status, headers } = channel.next().await? else {
        bail!("Expected machine response")
    };
    ensure!((200..600).contains(&status), "Invalid response status");
    let mut response = Response::builder().status(status);
    for (key, value) in headers {
        let name = HeaderName::try_from(key)?;
        if permitted(name.as_str()) && name != "content-encoding" {
            response = response.header(name, HeaderValue::try_from(value)?);
        }
    }
    let stream = chunks(channel).map_ok(Frame::data);
    Ok(response.body(StreamBody::new(stream).boxed_unsync())?)
}

async fn end(channel: &Channel) -> Result<()> {
    channel.tx.send(&json!({"kind":"end"})).await
}

fn chunks(channel: Channel) -> impl Stream<Item = Result<Bytes>> {
    stream::try_unfold(channel, |mut channel| async move {
        match channel.next().await? {
            Reply::Chunk { data } => Ok(Some((Bytes::from(B64.decode(data)?), channel))),
            Reply::End => Ok(None),
            _ => bail!("Unexpected machine response"),
        }
    })
}

fn permitted(name: &str) -> bool {
    !matches!(
        name,
        "authorization"
            | "proxy-authorization"
            | "cookie"
            | "set-cookie"
            | "host"
            | "content-length"
            | "connection"
            | "upgrade"
            | "transfer-encoding"
            | "keep-alive"
            | "te"
            | "trailer"
            | "proxy-authenticate"
            | "expect"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn probe_matches_the_cloud_registration_and_advertised_server_across_chunks() {
        let response = |body: &'static str| {
            let (first, last) = body.as_bytes().split_at(body.len() / 2);
            stream::iter([Ok(Bytes::from_static(first)), Ok(Bytes::from_static(last))])
        };
        let valid = r#"{"id":"server","machineId":"instance","cloudDeviceId":"cloud"}"#;
        for server in [None, Some("server")] {
            verify_identity("cloud", server, response(valid))
                .await
                .unwrap();
        }
        for invalid in [
            r#"{"id":"server","cloudDeviceId":"other"}"#,
            r#"{"id":"other","cloudDeviceId":"cloud"}"#,
            r#"{"id":"cloud","machineId":"cloud"}"#,
            r#"{"id":"server"}"#,
            "",
        ] {
            assert!(
                verify_identity("cloud", Some("server"), response(invalid))
                    .await
                    .is_err(),
                "{invalid}"
            );
        }
        assert!(
            verify_identity(
                "cloud",
                None,
                response(r#"{"id":"","cloudDeviceId":"cloud"}"#)
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn probe_limits_the_complete_info_body() {
        let mut body = br#"{"id":"server","cloudDeviceId":"cloud"}"#.to_vec();
        body.resize(MAX_INFO_BYTES, b' ');
        let frames = stream::iter([Ok(Bytes::from(body)), Ok(Bytes::from_static(b" "))]);
        assert!(verify_identity("cloud", None, frames).await.is_err());
    }
}
