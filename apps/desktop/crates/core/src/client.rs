mod local;
pub use local::ServerBuild;
pub(crate) mod identity;
pub(crate) mod pause;
mod requests;

use crate::endpoint::Endpoint;
use anyhow::{Context, Result};
use reqwest::{
    Method, RequestBuilder, Response, StatusCode,
    header::{AUTHORIZATION, HeaderValue},
};
use serde::{Serialize, de::DeserializeOwned};
use std::{
    fmt,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async, tungstenite::client::IntoClientRequest,
};

pub type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Clone)]
pub struct Client(Arc<Connection>);

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct ConnectionId(u64);

struct Connection {
    id: ConnectionId,
    pause: tokio::sync::watch::Sender<pause::UpdatePause>,
    window_id: OnceLock<String>,
    sandbox: Option<identity::CloudSandbox>,
    verified: OnceLock<identity::Identity>,
    transcript_details: AtomicBool,
    local: Option<local::Boot>,
    endpoint: Endpoint,
    relayed: bool,
    read_only: bool,
    http: reqwest::Client,
    authorization: Option<HeaderValue>,
}

impl Client {
    pub fn new(base: &str, token: Option<String>) -> Result<Self> {
        let endpoint = Endpoint::new(base)?;
        let local = local::Boot::launched(&endpoint)?;
        Self::connect(endpoint, token, false, local)
    }

    pub fn remote(base: &str, token: String) -> Result<Self> {
        let endpoint = Endpoint::new(base)?;
        anyhow::ensure!(
            endpoint.origin().starts_with("http://127.0.0.1:") && !token.trim().is_empty(),
            "Expected an authenticated local relay"
        );
        Self::connect(endpoint, Some(token), true, None)
    }

    pub fn is_relayed(&self) -> bool {
        self.0.relayed
    }

    pub fn is_remote(&self) -> bool {
        self.is_relayed() || !self.0.endpoint.loopback
    }

    fn connect(
        endpoint: Endpoint,
        token: Option<String>,
        relayed: bool,
        local: Option<local::Boot>,
    ) -> Result<Self> {
        let authorization = token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(bearer)
            .transpose()?;
        anyhow::ensure!(
            authorization.is_none()
                || endpoint.loopback
                || endpoint.origin().starts_with("https://"),
            "Use HTTPS to connect to a remote server with a token."
        );
        let http = reqwest::Client::builder()
            .user_agent(concat!("CodevisorDesktop/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT);
        let http = if endpoint.loopback {
            http.no_proxy()
        } else {
            http
        }
        .build()?;
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        Ok(Self(Arc::new(Connection {
            id: ConnectionId(NEXT_ID.fetch_add(1, Ordering::Relaxed)),
            pause: tokio::sync::watch::Sender::default(),
            window_id: OnceLock::new(),
            sandbox: None,
            verified: OnceLock::new(),
            transcript_details: AtomicBool::new(false),
            local,
            endpoint,
            relayed,
            read_only: false,
            http,
            authorization,
        })))
    }

    pub fn connection_id(&self) -> ConnectionId {
        self.0.id
    }

    pub fn set_window_id(&self, id: &str) {
        self.0.window_id.get_or_init(|| id.to_owned());
    }

    pub async fn post_prompt<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &impl Serialize,
    ) -> Result<T> {
        self.post(path, &self.prompt(body)).await
    }

    fn prompt<'a>(&'a self, body: &'a impl Serialize) -> impl Serialize + 'a {
        Self::prompt_with_window(body, self.0.window_id.get())
    }

    fn prompt_with_window<'a>(
        body: &'a impl Serialize,
        window: Option<&'a String>,
    ) -> impl Serialize + 'a {
        #[derive(Serialize)]
        struct WithWindow<'a, T> {
            #[serde(flatten)]
            body: &'a T,
            #[serde(rename = "clientId", skip_serializing_if = "Option::is_none")]
            window: Option<&'a String>,
        }
        WithWindow { body, window }
    }

    pub fn base_url(&self) -> &str {
        self.0.endpoint.origin()
    }

    pub fn request(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        let url = self.0.endpoint.url(path)?;
        anyhow::ensure!(
            !self.is_worktree_preview()
                || (matches!(method, Method::GET | Method::HEAD)
                    && !matches!(url.path().split('/').nth(2), Some("mcps" | "plugins"))),
            "The worktree preview connection is read-only."
        );
        let request = self.0.http.request(method, url);
        Ok(match &self.0.authorization {
            Some(token) => request.header(AUTHORIZATION, token.clone()),
            None => request,
        })
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        json(self.request(Method::GET, path)?).await
    }

    pub async fn post<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &(impl Serialize + ?Sized),
    ) -> Result<T> {
        json(self.json_request(Method::POST, path, body)?).await
    }

    pub async fn put<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &(impl Serialize + ?Sized),
    ) -> Result<T> {
        json(self.json_request(Method::PUT, path, body)?).await
    }

    pub async fn patch<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &(impl Serialize + ?Sized),
    ) -> Result<T> {
        json(self.json_request(Method::PATCH, path, body)?).await
    }

    pub async fn delete<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        json(self.request(Method::DELETE, path)?).await
    }

    pub async fn socket(&self, path: &str) -> Result<Socket> {
        anyhow::ensure!(
            !self.0.read_only || local::event_subscription(path),
            "The worktree preview connection only supports event subscriptions."
        );
        let url = self.0.endpoint.websocket(path)?;
        let mut request = url.as_str().into_client_request()?;
        if let Some(token) = &self.0.authorization {
            request.headers_mut().insert(AUTHORIZATION, token.clone());
        }
        let (socket, _) = tokio::time::timeout(CONNECT_TIMEOUT, connect_async(request))
            .await
            .context("Connection timed out")??;
        Ok(socket)
    }
}

fn bearer(value: &str) -> Result<HeaderValue> {
    let mut header =
        HeaderValue::from_str(&format!("Bearer {value}")).context("Invalid connection token")?;
    header.set_sensitive(true);
    Ok(header)
}

async fn json<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    let response = request
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| e.without_url())?;
    let body = checked(response).await?.bytes().await?;
    let data = if body.is_empty() {
        b"null"
    } else {
        body.as_ref()
    };
    serde_json::from_slice(data).context("Unexpected response from Codevisor Server")
}

#[derive(Debug)]
pub struct ServerError {
    pub status: StatusCode,
    pub message: String,
}

impl fmt::Display for ServerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.message.is_empty() {
            write!(f, "{}", self.status)
        } else {
            write!(f, "{} ({})", self.message, self.status.as_u16())
        }
    }
}

impl std::error::Error for ServerError {}

pub async fn checked(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body = response.text().await.unwrap_or_default();
    let message = server_message(&body).chars().take(1024).collect();
    Err(ServerError { status, message }.into())
}

fn server_message(body: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return body.trim().to_owned();
    };
    ["/message", "/error/message", "/error", "/detail", ""]
        .iter()
        .find_map(|key| value.pointer(key)?.as_str())
        .unwrap_or_default()
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_loopback_bridge_does_not_inherit_local_server_privileges() {
        let base = "http://127.0.0.1:4321";
        let bridge = Client::remote(base, "secret".into()).unwrap();
        assert!(bridge.is_relayed() && bridge.is_remote());
        let request = bridge
            .request(Method::GET, "/v1/info")
            .unwrap()
            .build()
            .unwrap();
        assert!(request.headers()[AUTHORIZATION].is_sensitive());
        assert!(bridge.request(Method::GET, "/outside").is_err());
        assert!(Client::remote(base, "  ".into()).is_err());
        assert!(Client::remote("http://127.0.0.1.example:1234", "secret".into()).is_err());
        assert!(Client::remote("https://example.org", "secret".into()).is_err());
    }

    #[test]
    fn control_identity_is_shared_only_by_the_originating_connection() {
        use serde_json::{json, to_value};
        let fresh = || Client::new("http://localhost:4521", None).unwrap();
        let client = fresh();
        let clone = client.clone();
        let other = fresh();
        let prompt = json!({"text":"draft"});
        client.set_window_id("window");
        assert_eq!(client.connection_id(), clone.connection_id());
        assert_ne!(client.connection_id(), other.connection_id());
        assert_eq!(
            to_value(clone.prompt(&prompt)).unwrap(),
            json!({"text":"draft","clientId":"window"})
        );
        assert_eq!(to_value(other.prompt(&prompt)).unwrap(), prompt);
    }

    #[test]
    fn rejects_remote_http_credentials_before_building_a_request() {
        for host in [
            "192.0.2.1",
            "example.test",
            "localhost.example",
            "[2001:db8::8]",
        ] {
            let address = format!("http://{host}:4500");
            let err = Client::new(&address, Some("private-value".into()))
                .err()
                .unwrap();
            assert!(err.to_string().contains("HTTPS"));
            assert!(!err.to_string().contains("private-value"));
            assert!(Client::new(&address, None).is_ok());
            assert!(Client::new(&format!("https://{host}"), Some("token".into())).is_ok());
        }
        for address in [
            "http://127.0.0.1:4500",
            "http://[::1]:4500",
            "http://localhost:4500",
        ] {
            assert!(Client::new(address, Some("token".into())).is_ok());
        }
    }

    #[test]
    fn direct_clients_distinguish_loopback_from_other_hosts() {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            let local = Client::new(&format!("http://{host}:4321"), None).unwrap();
            assert!(!local.is_remote() && !local.is_relayed());
        }
        let remote = Client::new("https://localhost.example", None).unwrap();
        assert!(remote.is_remote() && !remote.is_relayed());
    }
}
