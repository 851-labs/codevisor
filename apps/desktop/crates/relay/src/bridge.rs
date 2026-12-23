use crate::{
    Target,
    channel::Channel,
    http::{self, Body},
    socket,
};
use anyhow::{Result, ensure};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use futures_util::{StreamExt, stream::FuturesUnordered};
use http_body_util::{BodyExt, Empty};
use hyper::{
    Method, Request, Response,
    body::Incoming,
    header::{AUTHORIZATION, HOST, ORIGIN},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{convert::Infallible, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::timeout,
};
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use zeroize::Zeroizing;

pub(crate) const MAX_CLIENTS: usize = 64;

/// A single-machine loopback capability. Never persist or log its credentials.
pub struct Bridge {
    base: String,
    token: Arc<Zeroizing<String>>,
    task: JoinHandle<()>,
}

struct Access {
    host: String,
    token: Arc<Zeroizing<String>>,
    target: Arc<Target>,
}

impl Bridge {
    pub(crate) async fn start(target: Arc<Target>) -> Result<Self> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let host = listener.local_addr()?.to_string();
        let base = format!("http://{host}");
        let token = Arc::new(Zeroizing::new(
            URL_SAFE_NO_PAD.encode(codevisor_net::generate_secret_key()),
        ));
        let access = Arc::new(Access {
            host,
            token: token.clone(),
            target,
        });
        let task = tokio::spawn(serve(listener, access));
        Ok(Self { base, token, task })
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }
    pub fn token(&self) -> &str {
        &self.token
    }
    pub async fn shutdown(mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.task.abort()
    }
}

async fn serve(listener: TcpListener, access: Arc<Access>) {
    // All TCP and upgraded connections belong to this task, including idle ones.
    let mut clients = FuturesUnordered::new();
    loop {
        tokio::select! {
            result = listener.accept(), if clients.len() < MAX_CLIENTS => {
                let Ok((stream, _)) = result else { return };
                clients.push(client(stream, access.clone()));
            }
            Some(_) = clients.next(), if !clients.is_empty() => {}
        }
    }
}

async fn client(stream: TcpStream, access: Arc<Access>) -> Result<()> {
    let upgrade = Upgrade::default();
    let service = service_fn(|request| {
        let response = request_handler(&access, request, &upgrade);
        async move { Ok::<_, Infallible>(response.await) }
    });
    let parts = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(Duration::from_secs(10))
        .keep_alive(false)
        .serve_connection(TokioIo::new(stream), service)
        .without_shutdown()
        .await?;
    let channel = upgrade.lock().unwrap().take();
    if let Some(channel) = channel {
        socket::forward(parts.io.into_inner(), parts.read_buf.to_vec(), channel).await?;
    }
    Ok(())
}

type Upgrade = std::sync::Mutex<Option<Channel>>;

async fn request_handler(
    access: &Access,
    request: Request<Incoming>,
    upgrade: &Upgrade,
) -> Response<Body> {
    if !authorized(&request, &access.host, &access.token) {
        return empty(403);
    }
    let operation = async {
        let session = access.target.session().await?;
        if request.headers().contains_key("upgrade") {
            let key = socket_key(&request)?;
            let channel = session
                .open("ws", serde_json::json!({"path":request.uri().to_string()}))
                .await?;
            *upgrade.lock().unwrap() = Some(channel);
            return Ok(Response::builder()
                .status(101)
                .header("connection", "Upgrade")
                .header("upgrade", "websocket")
                .header("sec-websocket-accept", derive_accept_key(key))
                .body(empty_body())?);
        }
        http::forward(&session, request).await
    };
    match timeout(Duration::from_secs(90), operation).await {
        Ok(Ok(response)) => response,
        Ok(Err(_)) => empty(502),
        Err(_) => empty(504),
    }
}

fn authorized<T>(request: &Request<T>, host: &str, token: &str) -> bool {
    let headers = request.headers();
    let uri = request.uri();
    if uri.scheme().is_some()
        || uri.authority().is_some()
        || !uri.path().starts_with("/v1/")
        || headers.contains_key(ORIGIN)
        || headers.get(HOST).is_none_or(|v| v != host)
        || headers.get_all(HOST).iter().count() != 1
        || headers.get_all(AUTHORIZATION).iter().count() != 1
        || !matches!(
            *request.method(),
            Method::GET
                | Method::POST
                | Method::PUT
                | Method::PATCH
                | Method::DELETE
                | Method::HEAD
        )
    {
        return false;
    }
    let Some(value) = headers[AUTHORIZATION].as_bytes().strip_prefix(b"Bearer ") else {
        return false;
    };
    if !bool::from(token.as_bytes().ct_eq(value)) {
        return false;
    }
    let Ok(url) = url::Url::parse(&format!("http://{host}{uri}")) else {
        return false;
    };
    url.path() == uri.path() && url.fragment().is_none()
}

fn socket_key<T>(request: &Request<T>) -> Result<&[u8]> {
    let headers = request.headers();
    let has = |name: &str, expected: &str| {
        headers
            .get(name)
            .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(expected.as_bytes()))
    };
    ensure!(
        request.method() == Method::GET
            && has("connection", "upgrade")
            && has("upgrade", "websocket")
            && has("sec-websocket-version", "13"),
        "Invalid upgrade"
    );
    let key = headers
        .get("sec-websocket-key")
        .ok_or_else(|| anyhow::anyhow!("Missing WebSocket key"))?
        .as_bytes();
    ensure!(STANDARD.decode(key)?.len() == 16, "Invalid WebSocket key");
    Ok(key)
}

fn empty(status: u16) -> Response<Body> {
    Response::builder()
        .status(status)
        .body(empty_body())
        .unwrap()
}

fn empty_body() -> Body {
    Empty::new().map_err(|never| match never {}).boxed_unsync()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_cannot_authorize_a_different_origin_or_escape_the_api() {
        let request = |uri: &str| {
            Request::get(uri)
                .header(HOST, "127.0.0.1:4321")
                .header(AUTHORIZATION, "Bearer capability")
                .body(())
                .unwrap()
        };
        let valid = |req: &Request<()>| authorized(req, "127.0.0.1:4321", "capability");
        assert!(valid(&request("/v1/items/a%2Fb?filter=%23")));
        for path in [
            "/v1/../outside",
            "/v1/%2e%2e/secret",
            "/outside",
            "http://example.invalid/v1/info",
            "//example.invalid/v1/info",
        ] {
            assert!(!valid(&request(path)));
        }
        let mut duplicate = request("/v1/info");
        duplicate
            .headers_mut()
            .append(AUTHORIZATION, "Bearer capability".parse().unwrap());
        assert!(!valid(&duplicate));
    }
}
