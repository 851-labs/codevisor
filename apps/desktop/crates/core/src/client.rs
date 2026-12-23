use crate::endpoint::Endpoint;
use anyhow::{Context, Result};
use reqwest::{
    Method, RequestBuilder, Response, StatusCode,
    header::{AUTHORIZATION, HeaderValue},
};
use serde::{Serialize, de::DeserializeOwned};
use std::{fmt, sync::Arc, time::Duration};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async, tungstenite::client::IntoClientRequest,
};

pub type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(90);

#[derive(Clone)]
pub struct Client(Arc<Connection>);

struct Connection {
    endpoint: Endpoint,
    http: reqwest::Client,
    authorization: Option<HeaderValue>,
}

impl Client {
    pub fn new(base: &str, token: Option<String>) -> Result<Self> {
        let endpoint = Endpoint::new(base)?;
        let authorization = token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(bearer)
            .transpose()?;
        let http = reqwest::Client::builder()
            .user_agent(concat!("CodevisorDesktop/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()?;
        Ok(Self(Arc::new(Connection {
            endpoint,
            http,
            authorization,
        })))
    }

    pub fn base_url(&self) -> &str {
        self.0.endpoint.origin()
    }

    pub fn request(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        let url = self.0.endpoint.url(path)?;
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
        json(self.request(Method::POST, path)?.json(body)).await
    }

    pub async fn put<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &(impl Serialize + ?Sized),
    ) -> Result<T> {
        json(self.request(Method::PUT, path)?.json(body)).await
    }

    pub async fn patch<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &(impl Serialize + ?Sized),
    ) -> Result<T> {
        json(self.request(Method::PATCH, path)?.json(body)).await
    }

    pub async fn delete<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        json(self.request(Method::DELETE, path)?).await
    }

    pub async fn socket(&self, path: &str) -> Result<Socket> {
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
