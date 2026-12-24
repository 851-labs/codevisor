use crate::{ClientContext, Command, Connection, HostMachine, Request, WindowIdentity, wire};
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
const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const BROKER_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) fn start(
    window: &WindowIdentity,
    client: Client,
    runs_on: Option<HostMachine>,
) -> Option<Connection> {
    let client_id = window.id.to_string();
    let endpoint = Endpoint::new(&client, &client_id)?;
    let registration = register(window, client, runs_on);
    let (tx, requests) = mpsc::channel(1);
    desktop_core::spawn(async move {
        let registration = tokio::select! {
            biased;
            _ = tx.closed() => return,
            result = registration => result,
        };
        if let Some(registration) = registration {
            maintain(endpoint, registration, tx).await;
        }
    });
    Some(Connection {
        client_id,
        requests,
    })
}

struct Registration {
    hello: Message,
    pending_origin: Option<(Client, Uuid)>,
}

impl Registration {
    async fn send(&mut self, socket: &mut Socket) -> Result<()> {
        timeout(BROKER_TIMEOUT, socket.send(self.hello.clone())).await??;
        if let Some((client, id)) = self.pending_origin.take() {
            identify(&client, id);
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn register(
    window: &WindowIdentity,
    client: Client,
    runs_on: Option<HostMachine>,
) -> impl Future<Output = Option<Registration>> + use<> {
    let id = window.id;
    identify(&client, id);
    async move {
        let device = tokio::task::spawn_blocking(device_name).await.ok()?;
        Some(Registration {
            hello: hello(id, &device, runs_on.as_ref())?,
            pending_origin: None,
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn register(
    window: &WindowIdentity,
    client: Client,
    _runs_on: Option<HostMachine>,
) -> impl Future<Output = Option<Registration>> + use<> {
    let id = window.id;
    let supported = window.support.supports(&client);
    async move {
        if !supported.await {
            return None;
        }
        Some(Registration {
            hello: hello(id, "Codevisor Desktop", None)?,
            pending_origin: Some((client, id)),
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
pub(super) async fn wait_for_development_server(client: &Client) {
    loop {
        let health = client.verify_development_server();
        if let Ok(Ok(_)) = timeout(CONNECT_TIMEOUT, health).await {
            return;
        }
        sleep(RETRY).await;
    }
}

fn identify(client: &Client, id: Uuid) {
    #[cfg(debug_assertions)]
    eprintln!("Rust control window {id}");
    client.set_window_id(&id.to_string());
}

fn hello(id: Uuid, device: &str, runs_on: Option<&HostMachine>) -> Option<Message> {
    let name = format!("{device} ({:08X})", id.as_fields().0);
    wire::hello(&name, runs_on).ok().map(Message::binary)
}

#[cfg(target_os = "macos")]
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
    client: Client,
    url: Url,
    authorization: Option<HeaderValue>,
}

impl Endpoint {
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
        Some(Self {
            client: client.clone(),
            url,
            authorization,
        })
    }

    async fn connect(&self) -> Result<Socket> {
        let attempt = verified_socket(|| self.client.verify_development_server(), self.upgrade());
        timeout(CONNECT_TIMEOUT, attempt).await?
    }

    async fn upgrade(&self) -> Result<Socket> {
        let mut request = self.url.as_str().into_client_request()?;
        if let Some(auth) = &self.authorization {
            request.headers_mut().insert(AUTHORIZATION, auth.clone());
        }
        let config = WebSocketConfig::default()
            .max_message_size(Some(MAX_MESSAGE))
            .max_frame_size(Some(MAX_MESSAGE));
        let (socket, _) = connect_async_with_config(request, Some(config), false).await?;
        Ok(socket)
    }
}

async fn verified_socket<S, F: Future<Output = Result<bool>>>(
    verify: impl Fn() -> F,
    upgrade: impl Future<Output = Result<S>>,
) -> Result<S> {
    let development = verify().await?;
    let socket = upgrade.await?;
    if development {
        ensure!(
            verify().await?,
            "Development server changed during control handshake"
        );
    }
    Ok(socket)
}

async fn maintain(endpoint: Endpoint, mut registration: Registration, tx: mpsc::Sender<Request>) {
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
                _ = exchange(&mut socket, &mut registration, &tx) => (),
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

async fn exchange(
    socket: &mut Socket,
    registration: &mut Registration,
    tx: &mpsc::Sender<Request>,
) -> Result<()> {
    registration.send(socket).await?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    async fn verify_boot(current: &Cell<bool>) -> Result<bool> {
        ensure!(current.get(), "Server restarted");
        Ok(true)
    }

    #[tokio::test]
    async fn retries_require_fresh_health_before_opening_another_socket() {
        let current = Cell::new(true);
        let upgrades = Cell::new(0);
        let upgrade = || async {
            upgrades.set(upgrades.get() + 1);
            Ok(())
        };
        let connect = || verified_socket(|| verify_boot(&current), upgrade());

        connect().await.unwrap();
        current.set(false);
        assert!(connect().await.is_err());
        assert_eq!(upgrades.get(), 1);
        current.set(true);
        connect().await.unwrap();
        assert_eq!(upgrades.get(), 2);
    }

    #[tokio::test]
    async fn a_restart_during_upgrade_withholds_the_socket_from_registration() {
        let current = Cell::new(true);
        let result = verified_socket(|| verify_boot(&current), async {
            current.set(false);
            Ok(())
        })
        .await;
        assert!(!current.get());
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn non_development_connections_do_not_require_a_boot_record() {
        verified_socket(|| async { Ok(false) }, async { Ok(()) })
            .await
            .unwrap();
    }

    #[test]
    fn eligibility_keeps_control_and_discovery_on_the_selected_origin() {
        let endpoint = |base| Endpoint::new(&Client::new(base, None).unwrap(), "window");
        assert!(endpoint("http://localhost.example.invalid").is_none());
        assert!(endpoint("https://server.example.invalid").is_none());
        assert_eq!(
            endpoint("http://[::1]:8000").unwrap().url.as_str(),
            "ws://[::1]:8000/v1/clients/window/socket"
        );
    }
}
