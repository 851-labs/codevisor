use crate::{
    api::{Cloud, Token, send},
    error::{Problem, Result},
    identity::Identity,
    links::{Origin, valid_token},
    roster::{Change, Machine, Roster},
};
use desktop_core::Socket;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::mpsc,
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        http::{HeaderValue, Request},
    },
};

const READY: Duration = Duration::from_secs(15);
const HEARTBEAT: Duration = Duration::from_secs(30);
const PONG: Duration = Duration::from_secs(10);
const RETRY: Duration = Duration::from_millis(500);

#[cfg(test)]
mod tests;

pub(crate) enum Update {
    Welcome {
        machines: Roster,
        #[cfg(feature = "relay")]
        config: desktop_relay::Config,
    },
    Change(Change),
}

type Updates = mpsc::Sender<Result<Update>>;

#[derive(Deserialize)]
struct Ticket {
    ticket: String,
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "kebab-case", rename_all_fields = "camelCase")]
enum Frame {
    Welcome {
        protocol: u32,
        connection_id: String,
        resume: Option<String>,
        machines: Roster,
        #[cfg(feature = "relay")]
        #[serde(flatten)]
        config: desktop_relay::Config,
    },
    Presence {
        machine: Box<Machine>,
        #[serde(default)]
        removed: bool,
    },
    MachineReset {
        machine_id: String,
    },
    Error {
        code: String,
        machine_id: Option<String>,
        channel_id: Option<String>,
    },
    Pong,
    #[serde(other)]
    Other,
}

pub(crate) async fn maintain(
    cloud: Cloud,
    token: Token,
    identity: Arc<Identity>,
    updates: Updates,
) {
    let mut resume = None;
    let mut delay = RETRY;
    loop {
        let result = timeout(READY, connect(&cloud, &token, &identity, &mut resume))
            .await
            .unwrap_or(Err(Problem::Network));
        let error = match result {
            Ok((mut socket, welcome)) => {
                delay = RETRY;
                if updates.send(Ok(welcome)).await.is_err() {
                    return;
                }
                keep_alive(&mut socket, &updates, &mut resume)
                    .await
                    .err()
                    .unwrap_or(Problem::Network)
            }
            Err(error) => error,
        };
        if updates.send(Err(error)).await.is_err()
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

async fn connect(
    cloud: &Cloud,
    token: &Token,
    identity: &Identity,
    resume: &mut Option<String>,
) -> Result<(Socket, Update)> {
    let ticket: Ticket = send(token.auth(cloud.post("/api/realtime/tickets")))
        .await?
        .decode()?;
    let request = request(&cloud.realtime, ticket, identity)?;
    let (mut socket, _) = connect_async(request).await.map_err(|_| Problem::Network)?;
    socket
        .send(hello(identity, resume.as_deref()))
        .await
        .map_err(|_| Problem::Network)?;
    loop {
        let frame = receive(&mut socket).await?;
        if let Some(welcome @ Update::Welcome { .. }) = frame.update(resume)? {
            return Ok((socket, welcome));
        }
    }
}

fn request(origin: &Origin, ticket: Ticket, identity: &Identity) -> Result<Request<()>> {
    if !valid_token(&ticket.ticket) {
        return Err(Problem::Response);
    }
    let mut request = origin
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
    Ok(request)
}

fn hello(identity: &Identity, resume: Option<&str>) -> Message {
    let mut hello = json!({"t":"hello","protocol":2,"device":identity.device});
    if let Some(value) = resume {
        hello["resume"] = json!(value);
    }
    Message::text(hello.to_string())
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

async fn keep_alive(
    socket: &mut Socket,
    updates: &Updates,
    resume: &mut Option<String>,
) -> Result<()> {
    loop {
        let ping = sleep(HEARTBEAT);
        tokio::pin!(ping);
        loop {
            tokio::select! {
                _ = &mut ping => break,
                frame = receive(socket) => { frame?.deliver(updates,resume).await?; }
            }
        }
        timeout(PONG, async {
            socket
                .send(Message::text(r#"{"t":"ping"}"#))
                .await
                .map_err(|_| Problem::Network)?;
            while !receive(socket).await?.deliver(updates, resume).await? {}
            Ok(())
        })
        .await
        .map_err(|_| Problem::Network)??;
    }
}

impl Frame {
    async fn deliver(self, updates: &Updates, resume: &mut Option<String>) -> Result<bool> {
        if matches!(self, Self::Pong) {
            return Ok(true);
        }
        if let Some(update) = self.update(resume)? {
            updates
                .send(Ok(update))
                .await
                .map_err(|_| Problem::Network)?;
        }
        Ok(false)
    }

    fn update(self, resume: &mut Option<String>) -> Result<Option<Update>> {
        let change = match self {
            Self::Welcome {
                protocol: 2,
                connection_id,
                resume: next,
                machines,
                #[cfg(feature = "relay")]
                config,
            } if !connection_id.trim().is_empty() => {
                *resume = next;
                return Ok(Some(Update::Welcome {
                    machines,
                    #[cfg(feature = "relay")]
                    config,
                }));
            }
            Self::Welcome { .. } => return Err(Problem::Protocol),
            Self::Presence { machine, .. } if machine.id().trim().is_empty() => {
                return Err(Problem::Response);
            }
            Self::Presence {
                machine,
                removed: true,
            } => Change::Remove(machine.target.device_id),
            Self::Presence { machine, .. } => Change::Presence(machine),
            Self::MachineReset { machine_id } => Change::Offline(machine_id),
            Self::Error { code, .. } if code == "unsupported-protocol" => {
                return Err(Problem::Protocol);
            }
            Self::Error {
                code,
                machine_id: Some(id),
                channel_id: None,
            } => match code.as_str() {
                "machine-offline" => Change::Offline(id),
                "unknown-machine" => Change::Remove(id),
                _ => return Ok(None),
            },
            _ => return Ok(None),
        };
        Ok(Some(Update::Change(change)))
    }
}
