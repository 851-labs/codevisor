use crate::channel::{Channel, Session};
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use futures_util::stream;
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

pub async fn probe(session: &Arc<Session>) -> Result<()> {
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
    while chunk(&mut channel).await?.is_some() {}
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
    let stream = stream::try_unfold(channel, |mut channel| async move {
        let next = chunk(&mut channel).await?;
        Ok::<_, anyhow::Error>(next.map(|data| (Frame::data(data), channel)))
    });
    Ok(response.body(StreamBody::new(stream).boxed_unsync())?)
}

async fn end(channel: &Channel) -> Result<()> {
    channel.tx.send(&json!({"kind":"end"})).await
}

async fn chunk(channel: &mut Channel) -> Result<Option<Bytes>> {
    match channel.next().await? {
        Reply::Chunk { data } => Ok(Some(Bytes::from(B64.decode(data)?))),
        Reply::End => Ok(None),
        _ => bail!("Unexpected machine response"),
    }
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
