use crate::{ClientContext, Command, Connection, HostMachine, Request, wire};
use anyhow::{Result, bail, ensure};
use desktop_core::{Client, Socket};
use futures_util::{SinkExt, StreamExt};
use reqwest::{
    Method,
    header::{AUTHORIZATION, HeaderValue},
};
use std::{collections::VecDeque, time::Duration};
use tokio::{
    sync::{mpsc, oneshot},
    time::{Instant, sleep, timeout, timeout_at},
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        protocol::{CloseFrame, WebSocketConfig, frame::coding::CloseCode},
    },
};
use url::{Host, Url};
use uuid::Uuid;

const MAX_MESSAGE: usize = 2 * 1024 * 1024;
const RETRY: Duration = Duration::from_secs(2);
const BROKER_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) fn start(client: Client, id: Uuid, runs_on: Option<HostMachine>) -> Option<Connection> {
    let client_id = id.to_string();
    let endpoint = Endpoint::new(&client, &client_id)?;
    let (tx, requests) = mpsc::channel(1);
    desktop_core::spawn(async move {
        let Ok(device) = tokio::task::spawn_blocking(device_name).await else {
            return;
        };
        let name = format!("{device} ({:08X})", id.as_fields().0);
        if let Ok(hello) = wire::hello(&name, runs_on.as_ref()) {
            maintain(endpoint, Message::binary(hello), tx).await;
        }
    });
    Some(Connection {
        client_id,
        requests,
    })
}

// Match ThisDevice's localized display name. NSHost is deprecated for DNS lookups.
#[allow(deprecated)]
fn device_name() -> String {
    use objc2_foundation::{NSHost, NSProcessInfo};
    objc2::rc::autoreleasepool(|_| {
        NSHost::currentHost()
            .localizedName()
            .unwrap_or_else(|| NSProcessInfo::processInfo().hostName())
            .to_string()
    })
}

struct Endpoint {
    url: Url,
    authorization: Option<HeaderValue>,
}

impl Endpoint {
    // Use core's authenticated request because Client::socket cannot set the
    // Swift message limit before tungstenite buffers a fragmented message.
    fn new(client: &Client, id: &str) -> Option<Self> {
        let path = format!("/v1/clients/{id}/socket");
        let request = client.request(Method::GET, &path).ok()?.build().ok()?;
        let authorization = request.headers().get(AUTHORIZATION).cloned();
        let mut url = request.url().clone();
        let local = match url.host()? {
            Host::Domain(name) => name == "localhost",
            Host::Ipv4(ip) => ip.is_loopback(),
            Host::Ipv6(ip) => ip.is_loopback(),
        };
        let scheme = match url.scheme() {
            "https" if local || authorization.is_some() => "wss",
            "http" if local => "ws",
            _ => return None,
        };
        url.set_scheme(scheme).ok()?;
        Some(Self { url, authorization })
    }

    async fn connect(&self) -> Result<Socket> {
        let mut request = self.url.as_str().into_client_request()?;
        if let Some(auth) = &self.authorization {
            request.headers_mut().insert(AUTHORIZATION, auth.clone());
        }
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_MESSAGE))
            .max_frame_size(Some(MAX_MESSAGE));
        let connect = connect_async_with_config(request, Some(config), false);
        let (socket, _) = timeout(Duration::from_secs(12), connect).await??;
        Ok(socket)
    }
}

async fn maintain(endpoint: Endpoint, hello: Message, tx: mpsc::Sender<Request>) {
    loop {
        let connected = tokio::select! {
            biased;
            _ = tx.closed() => return,
            result = endpoint.connect() => result,
        };
        if let Ok(mut socket) = connected {
            tokio::select! {
                biased;
                _ = tx.closed() => (),
                _ = exchange(&mut socket, hello.clone(), &tx) => (),
            }
            let away = CloseFrame {
                code: CloseCode::Away,
                reason: Default::default(),
            };
            let _ = timeout(Duration::from_secs(1), socket.close(Some(away))).await;
        }
        tokio::select! {
            _ = tx.closed() => return,
            _ = sleep(RETRY) => (),
        }
    }
}

struct Packet {
    message: Message,
    deadline: Instant,
}

async fn exchange(socket: &mut Socket, hello: Message, tx: &mpsc::Sender<Request>) -> Result<()> {
    timeout(BROKER_TIMEOUT, socket.send(hello)).await??;
    let mut queue = VecDeque::new();
    loop {
        let packet = match queue.pop_front() {
            Some(packet) => packet,
            None => read(socket).await?,
        };
        ensure!(Instant::now() < packet.deadline, "Command expired");
        let incoming = wire::decode(&packet.message.into_data())?;
        let result = match incoming.command {
            Ok(command) => {
                timeout_at(packet.deadline, dispatch(socket, tx, command, &mut queue)).await??
            }
            Err(reason) => Err(reason.to_owned()),
        };
        let data = wire::response(
            &incoming.request_id,
            result.as_ref().map_err(String::as_str),
        )?;
        timeout_at(packet.deadline, socket.send(Message::binary(data))).await??;
    }
}

// Keep processing pings and disconnects while the UI is busy. Dispatch the
// next command only after acknowledging the current one.
async fn dispatch(
    socket: &mut Socket,
    tx: &mpsc::Sender<Request>,
    command: Command,
    queue: &mut VecDeque<Packet>,
) -> Result<Result<ClientContext, String>> {
    let (reply, response) = oneshot::channel();
    let pending = async {
        let _ = tx.send(Request { command, reply }).await;
        response
            .await
            .unwrap_or_else(|_| Err("UI control is unavailable".into()))
    };
    tokio::pin!(pending);
    loop {
        tokio::select! {
            biased;
            result = &mut pending => return Ok(result),
            next = read(socket) => {
                let next = next?;
                let bytes: usize = queue.iter().map(|p| p.message.len()).sum();
                ensure!(queue.len() < 64 && bytes + next.message.len() <= MAX_MESSAGE, "Control queue full");
                queue.push_back(next);
            }
        }
    }
}

async fn read(socket: &mut Socket) -> Result<Packet> {
    while let Some(message) = socket.next().await {
        match message? {
            message @ (Message::Text(_) | Message::Binary(_)) => {
                return Ok(Packet {
                    message,
                    deadline: Instant::now() + BROKER_TIMEOUT,
                });
            }
            Message::Close(_) => {
                socket.flush().await?;
                break;
            }
            _ => {}
        }
    }
    bail!("Control socket closed")
}
