mod access;
#[cfg(test)]
mod tests;

use super::Launch;
use access::{APP_TOKEN, Access};
use anyhow::Result;
use desktop_core::Client;
use futures::TryStreamExt;
use http_body_util::{BodyExt, Empty, Limited, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Frame, Incoming},
    header::{CACHE_CONTROL, CONTENT_TYPE},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use std::{
    convert::Infallible,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::TcpListener,
    task::{JoinHandle, JoinSet},
    time::timeout,
};
use url::Url;
use uuid::Uuid;

type Body = UnsyncBoxBody<Bytes, reqwest::Error>;

pub(super) struct Mount {
    capability: String,
    listener: JoinHandle<()>,
}

impl Mount {
    pub fn contains_capability(&self, value: &str) -> bool {
        crate::privacy::reflects(value, &self.capability)
    }
}

impl Drop for Mount {
    fn drop(&mut self) {
        self.listener.abort();
    }
}

pub(super) async fn mount(client: Client, launch: &mut Launch) -> Result<()> {
    anyhow::ensure!(
        client.is_relayed(),
        "Expected an authenticated Cloud connection"
    );
    let addresses = [
        SocketAddr::from((Ipv6Addr::LOCALHOST, 0)),
        SocketAddr::from((Ipv4Addr::new(127, 0, 0, 2), 0)),
        SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
    ];
    let listener = TcpListener::bind(addresses.as_slice()).await?;
    let capability = Uuid::new_v4().simple().to_string();
    let access = Arc::new(Access {
        host: listener.local_addr()?.to_string(),
        prefix: format!("/{capability}"),
        launch: launch.url.clone(),
    });
    launch.url = Url::parse(&format!(
        "http://{}{}{}",
        access.host,
        access.prefix,
        &access.launch[url::Position::BeforePath..]
    ))?;
    let listener = tokio::spawn(async move {
        let mut connections = JoinSet::new();
        loop {
            tokio::select! {
                Some(_) = connections.join_next(), if !connections.is_empty() => {}
                accepted = listener.accept(), if connections.len() < 24 => {
                    let Ok((socket, _)) = accepted else { break };
                    let access = access.clone();
                    let client = client.clone();
                    connections.spawn(async move {
                        let requests = service_fn(|request| handle(&access, &client, request));
                        let connection = http1::Builder::new().keep_alive(false)
                            .serve_connection(TokioIo::new(socket), requests);
                        let _ = timeout(Duration::from_secs(120), connection).await;
                    });
                }
            }
        }
    });
    launch.mount = Some(Arc::new(Mount {
        capability,
        listener,
    }));
    Ok(())
}

fn empty(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Empty::new().map_err(|never| match never {}).boxed_unsync());
    *response.status_mut() = status;
    response
}

async fn handle(
    access: &Access,
    client: &Client,
    request: Request<Incoming>,
) -> Result<Response<Body>, Infallible> {
    let Some(path) = access.route(&request) else {
        return Ok(empty(StatusCode::FORBIDDEN));
    };
    let Ok(mut outbound) = client.request(request.method().clone(), path) else {
        return Ok(empty(StatusCode::BAD_REQUEST));
    };
    if request.method() == Method::POST {
        outbound = outbound
            .header(CONTENT_TYPE, "application/json")
            .header(APP_TOKEN, &request.headers()[APP_TOKEN]);
        let Ok(body) = Limited::new(request.into_body(), 8 * 1024 * 1024)
            .collect()
            .await
        else {
            return Ok(empty(StatusCode::PAYLOAD_TOO_LARGE));
        };
        outbound = outbound.body(body.to_bytes());
    }
    let Ok(page) = outbound.send().await else {
        return Ok(empty(StatusCode::BAD_GATEWAY));
    };
    if page.status().is_redirection() {
        return Ok(empty(StatusCode::BAD_GATEWAY));
    }
    let mut response = Response::builder()
        .status(page.status())
        .header(CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer");
    for name in [
        "content-type",
        "content-security-policy",
        "permissions-policy",
        "x-frame-options",
    ] {
        for value in page.headers().get_all(name) {
            response = response.header(name, value);
        }
    }
    let stream = page.bytes_stream().map_ok(Frame::data);
    Ok(response
        .body(StreamBody::new(stream).boxed_unsync())
        .unwrap_or_else(|_| empty(StatusCode::BAD_GATEWAY)))
}
