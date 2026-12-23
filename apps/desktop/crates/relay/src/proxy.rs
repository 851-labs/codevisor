mod credentials;
mod route;
mod trace;

pub(super) use credentials::Credentials;
pub(super) use trace::Event;

use crate::{
    Target,
    bridge::empty,
    byte_stream::{ByteStream, MAX_CHUNK},
    channel::Session,
    http::Body,
};
use anyhow::{Result, ensure};
use credentials::Lease;
use http_body_util::BodyExt;
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    client::conn::http1,
    header::{HeaderValue, PROXY_AUTHENTICATE, PROXY_AUTHORIZATION},
    upgrade::Upgraded,
};
use hyper_util::rt::TokioIo;
use std::sync::Arc;
use tokio::{
    io::{AsyncReadExt, copy_bidirectional_with_sizes, join},
    net::TcpStream,
    sync::mpsc,
};

pub(super) struct Driver {
    connection: http1::Connection<TokioIo<ByteStream>, Incoming>,
    lease: Lease,
}

pub(super) struct Tunnel {
    stream: Upgraded,
    lease: Lease,
}

pub(super) fn is_proxy<T>(request: &Request<T>) -> bool {
    request.uri().scheme().is_some()
        || (request.method() == Method::CONNECT && request.uri().authority().is_some())
}

pub(super) async fn forward(
    target: &Target,
    host: &str,
    token: &str,
    mut request: Request<Incoming>,
    driver: &mpsc::Sender<Driver>,
) -> Result<(Response<Body>, Option<Tunnel>)> {
    Event::ProxyReceived.trace();
    let Some((session, lease)) = authorize(target, &request).await else {
        return Ok((challenge(), None));
    };
    let route = match route::prepare(&mut request, host, token) {
        Ok(route) => route,
        Err(status) => return Ok((empty(status), None)),
    };

    Event::OpeningStream.trace();
    let io = ByteStream::new(session.loopback().await?);
    Event::StreamOpened.trace();
    let (mut send, connection) = http1::handshake(TokioIo::new(io)).await?;
    ensure!(
        driver
            .try_send(Driver {
                connection,
                lease: lease.clone()
            })
            .is_ok(),
        "Browser connection stopped"
    );
    let mut response = send.send_request(request).await?;
    if response.status() == StatusCode::PROXY_AUTHENTICATION_REQUIRED {
        Event::MachineChallenge.trace();
        session.browser.reject(&lease);
        return Ok((challenge(), None));
    }
    match response.status().as_u16() {
        400..=499 => Event::MachineDenied,
        500..=599 => Event::MachineGatewayError,
        _ => Event::MachineResponse,
    }
    .trace();
    let tunnel = if route
        .upgrades(&mut response)
        .inspect_err(|_| Event::InvalidResponse.trace())?
    {
        let stream = hyper::upgrade::on(&mut response).await?;
        Some(Tunnel { stream, lease })
    } else {
        None
    };
    Ok((
        response.map(|body| body.map_err(Into::into).boxed_unsync()),
        tunnel,
    ))
}

async fn authorize(target: &Target, request: &Request<Incoming>) -> Option<(Arc<Session>, Lease)> {
    let mut supplied = request.headers().get_all(PROXY_AUTHORIZATION).iter();
    let Some(auth) = supplied.next() else {
        Event::AuthenticationMissing.trace();
        return None;
    };
    if supplied.next().is_some() {
        Event::AuthenticationDuplicate.trace();
        return None;
    }
    let slot = target.session.lock().await;
    let Some(session) = slot.as_ref().filter(|s| s.alive()) else {
        Event::SessionUnavailable.trace();
        return None;
    };
    let Some(lease) = session.browser.authorize(auth) else {
        Event::AuthenticationUnknown.trace();
        return None;
    };
    Event::AuthenticationAccepted.trace();
    Some((session.clone(), lease))
}

fn challenge() -> Response<Body> {
    let mut response = empty(407);
    response.headers_mut().insert(
        PROXY_AUTHENTICATE,
        HeaderValue::from_static("Basic realm=\"Codevisor browser\""),
    );
    response
}

impl Driver {
    pub async fn run(mut self) {
        tokio::select! {
            result = self.connection.with_upgrades() => {
                if result.is_err() { Event::RelayError.trace(); }
            }
            _ = self.lease.revoked() => Event::Revoked.trace(),
        }
    }
}

impl Tunnel {
    pub async fn run(mut self, mut local: TcpStream, buffered: Bytes) -> Result<()> {
        Event::TunnelEstablished.trace();
        let mut remote = TokioIo::new(self.stream);
        let (read, write) = local.split();
        let mut local = join(buffered.as_ref().chain(read), write);
        tokio::select! {
            result = copy_bidirectional_with_sizes(&mut local, &mut remote, MAX_CHUNK, MAX_CHUNK) => {
                result.inspect_err(|_| Event::TunnelError.trace())?;
                Event::TunnelEnded.trace();
                Ok(())
            }
            _ = self.lease.revoked() => {
                Event::Revoked.trace();
                Ok(())
            },
        }
    }
}
