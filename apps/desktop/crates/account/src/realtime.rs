use crate::{
    api::{Cloud, Token, send},
    error::{Problem, Result},
    identity::Identity,
    links::valid_token,
};
use desktop_core::Socket;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

#[derive(Deserialize)]
struct Ticket {
    ticket: String,
}
#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Frame {
    Welcome {
        protocol: u32,
        #[serde(rename = "connectionId")]
        connection_id: String,
        resume: Option<String>,
    },
    Pong,
    #[serde(other)]
    Other,
}
const READY: Duration = Duration::from_secs(15);
const HEARTBEAT: Duration = Duration::from_secs(30);
const PONG: Duration = Duration::from_secs(10);

async fn connect(
    cloud: &Cloud,
    token: &Token,
    identity: &Identity,
    resume: &Option<String>,
) -> Result<(Socket, Option<String>)> {
    let ticket: Ticket = send(token.auth(cloud.post("/api/realtime/tickets")))
        .await?
        .decode()?;
    if !valid_token(&ticket.ticket) {
        return Err(Problem::Response);
    }
    let mut request = cloud
        .realtime
        .websocket()?
        .as_str()
        .into_client_request()
        .map_err(|_| Problem::Origin)?;
    let mut header = HeaderValue::from_str(&ticket.ticket).map_err(|_| Problem::Response)?;
    header.set_sensitive(true);
    request.headers_mut().insert("x-codevisor-ticket", header);
    request.headers_mut().insert(
        "x-codevisor-tunnel-endpoint",
        HeaderValue::from_str(&identity.device.tunnel_endpoint_id)
            .map_err(|_| Problem::Identity)?,
    );
    let (mut socket, _) = connect_async(request).await.map_err(|_| Problem::Network)?;
    let mut hello = json!({"t":"hello","protocol":2,"device":identity.device});
    if let Some(value) = resume {
        hello["resume"] = json!(value);
    }
    socket
        .send(Message::text(hello.to_string()))
        .await
        .map_err(|_| Problem::Network)?;
    loop {
        match receive(&mut socket).await? {
            Frame::Welcome {
                protocol: 2,
                connection_id,
                resume,
            } if !connection_id.is_empty() => return Ok((socket, resume)),
            Frame::Welcome { .. } => return Err(Problem::Protocol),
            _ => {}
        }
    }
}

async fn receive(socket: &mut Socket) -> Result<Frame> {
    match socket.next().await {
        Some(Ok(Message::Close(Some(frame)))) => match u16::from(frame.code) {
            4200 => Err(Problem::Protocol),
            4201 => Err(Problem::Expired),
            _ => Err(Problem::Network),
        },
        Some(Ok(Message::Text(data))) => serde_json::from_str(&data).map_err(|_| Problem::Response),
        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => Err(Problem::Network),
        _ => Ok(Frame::Other),
    }
}

async fn keep_alive(socket: &mut Socket) -> Result<()> {
    loop {
        let ping = sleep(HEARTBEAT);
        tokio::pin!(ping);
        loop {
            tokio::select! {
                _ = &mut ping => break,
                frame = receive(socket) => { frame?; }
            }
        }
        timeout(PONG, async {
            socket
                .send(Message::text(r#"{"t":"ping"}"#))
                .await
                .map_err(|_| Problem::Network)?;
            while !matches!(receive(socket).await?, Frame::Pong) {}
            Ok(())
        })
        .await
        .map_err(|_| Problem::Network)??;
    }
}

pub(crate) async fn maintain(
    cloud: Cloud,
    token: Token,
    identity: Arc<Identity>,
    status: tokio::sync::watch::Sender<Result<()>>,
) {
    let mut resume = None;
    let mut delay = Duration::from_millis(500);
    loop {
        let result = timeout(READY, connect(&cloud, &token, &identity, &resume))
            .await
            .unwrap_or(Err(Problem::Network));
        let error = match result {
            Ok((mut socket, next)) => {
                resume = next;
                delay = Duration::from_millis(500);
                if status.send(Ok(())).is_err() {
                    return;
                }
                keep_alive(&mut socket)
                    .await
                    .err()
                    .unwrap_or(Problem::Network)
            }
            Err(error) => error,
        };
        if status.send(Err(error)).is_err()
            || matches!(
                error,
                Problem::Expired | Problem::Protocol | Problem::Identity
            )
        {
            return;
        }
        sleep(delay).await;
        delay = (delay * 2).min(Duration::from_secs(5));
    }
}
