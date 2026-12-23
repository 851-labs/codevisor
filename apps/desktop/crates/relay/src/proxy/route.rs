use super::Event;
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use hyper::{
    HeaderMap, Method, Request, Response, StatusCode, Uri, Version,
    header::{
        AUTHORIZATION, CONNECTION, CONTENT_LENGTH, COOKIE, EXPECT, HOST, HeaderName, HeaderValue,
        ORIGIN, PROXY_AUTHENTICATE, PROXY_AUTHORIZATION, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY,
        SEC_WEBSOCKET_VERSION, TE, TRAILER, TRANSFER_ENCODING, UPGRADE,
    },
};
use subtle::ConstantTimeEq;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use url::Url;

pub(super) enum Route {
    Http,
    Connect,
    WebSocket { accept: String },
}

pub(super) fn prepare<T>(
    request: &mut Request<T>,
    bridge: &str,
    token: &str,
) -> Result<Route, u16> {
    let connect = request.method() == Method::CONNECT;
    let headers = request.headers();
    let host = single(headers, HOST).ok_or_else(|| denied(Event::HostMissingOrDuplicate))?;
    let port =
        destination(request.uri(), connect).ok_or_else(|| denied(Event::InvalidDestination))?;
    if !host_matches(request.uri(), host, port, connect) {
        return Err(denied(Event::HostMismatch));
    }
    if bridge
        .rsplit_once(':')
        .is_some_and(|(_, p)| p.parse() == Ok(port))
    {
        Event::SelfTarget.trace();
        return Err(403);
    }

    if !valid_origin(headers, bridge) {
        Event::OriginDenied.trace();
        return Err(403);
    }
    if !site_authorization(headers, token) {
        Event::SiteAuthorizationDenied.trace();
        return Err(403);
    }
    if headers.contains_key(PROXY_AUTHENTICATE)
        || headers.contains_key(TRAILER)
        || headers.contains_key(TRANSFER_ENCODING) && !is(headers, TRANSFER_ENCODING, "chunked")
    {
        return Err(denied(Event::InvalidFraming));
    }
    let route = classify(request).ok_or_else(|| denied(Event::UnsupportedRequest))?;
    let headers = request.headers_mut();
    let upgrading = matches!(route, Route::WebSocket { .. });
    strip_hops(headers, upgrading).map_err(|_| denied(Event::InvalidHopHeaders))?;
    headers
        .get_mut(PROXY_AUTHORIZATION)
        .ok_or(407u16)?
        .set_sensitive(true);
    if matches!(route, Route::Http) {
        headers.insert(CONNECTION, HeaderValue::from_static("close"));
    }
    Ok(route)
}

fn denied(reason: Event) -> u16 {
    reason.trace();
    400
}

impl Route {
    pub fn upgrades<T>(&self, response: &mut Response<T>) -> Result<bool> {
        let switching = response.status() == StatusCode::SWITCHING_PROTOCOLS;
        if switching {
            let Self::WebSocket { accept } = self else {
                anyhow::bail!("Unexpected proxy upgrade");
            };
            let headers = response.headers();
            ensure!(
                is(headers, UPGRADE, "websocket")
                    && single(headers, SEC_WEBSOCKET_ACCEPT) == Some(accept),
                "Invalid proxy upgrade"
            );
        }
        let connect = matches!(self, Self::Connect) && response.status().is_success();
        let headers = response.headers_mut();
        if switching || connect {
            ensure!(!has_body(headers), "Invalid proxy tunnel response");
            headers.remove(CONTENT_LENGTH);
        }
        headers.remove(PROXY_AUTHORIZATION);
        headers.remove(PROXY_AUTHENTICATE);
        strip_hops(headers, switching)?;
        Ok(switching || connect)
    }
}

fn classify<T>(request: &Request<T>) -> Option<Route> {
    let headers = request.headers();
    if request.method() == Method::CONNECT {
        if has_body(headers)
            || [ORIGIN, AUTHORIZATION, COOKIE, UPGRADE, EXPECT]
                .iter()
                .any(|key| headers.contains_key(key))
        {
            return None;
        }
        return Some(Route::Connect);
    }
    if !matches!(
        *request.method(),
        Method::GET
            | Method::HEAD
            | Method::POST
            | Method::PUT
            | Method::PATCH
            | Method::DELETE
            | Method::OPTIONS
    ) {
        return None;
    }
    if !headers.contains_key(UPGRADE) {
        return Some(Route::Http);
    }
    if request.method() != Method::GET
        || request.version() != Version::HTTP_11
        || has_body(headers)
        || !is(headers, UPGRADE, "websocket")
        || !is(headers, SEC_WEBSOCKET_VERSION, "13")
    {
        return None;
    }
    let key = single(headers, SEC_WEBSOCKET_KEY)?;
    (STANDARD.decode(key).ok()?.len() == 16).then(|| Route::WebSocket {
        accept: derive_accept_key(key.as_bytes()),
    })
}

fn destination(uri: &Uri, connect: bool) -> Option<u16> {
    if connect {
        if uri.scheme().is_some() || uri.path_and_query().is_some() {
            return None;
        }
    } else if uri.scheme_str() != Some("http") || uri.path().contains('\\') {
        return None;
    }
    let authority = uri.authority()?;
    let name = authority.host();
    if name.is_empty() || !valid_host(name) {
        return None;
    }
    let suffix = authority.as_str().strip_prefix(name)?;
    let port = if !connect && suffix.is_empty() {
        80
    } else {
        let digits = suffix.strip_prefix(':')?;
        if digits.len() > 5 || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        digits.parse::<u16>().ok()?
    };
    (port > 0).then_some(port)
}

fn host_matches(uri: &Uri, host: &str, port: u16, connect: bool) -> bool {
    let Some(authority) = uri.authority() else {
        return false;
    };
    let exact = host.eq_ignore_ascii_case(authority.as_str());
    let default = !connect
        && port == 80
        && host
            .strip_suffix(":80")
            .unwrap_or(host)
            .eq_ignore_ascii_case(authority.host());
    exact || default
}

fn valid_host(name: &str) -> bool {
    if name.starts_with('[') {
        return name
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .is_some_and(|ip| ip.parse::<std::net::Ipv6Addr>().is_ok());
    }
    name.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && url::Host::parse(name).is_ok_and(|parsed| parsed.to_string().eq_ignore_ascii_case(name))
}

fn valid_origin(headers: &HeaderMap, bridge: &str) -> bool {
    if !headers.contains_key(ORIGIN) {
        return true;
    }
    let Some(value) = single(headers, ORIGIN) else {
        return false;
    };
    if value == "null" {
        return true;
    }
    Url::parse(value).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.origin().ascii_serialization() == value
            && url[url::Position::BeforeHost..url::Position::AfterPort] != *bridge
    })
}

fn site_authorization(headers: &HeaderMap, token: &str) -> bool {
    if !headers.contains_key(AUTHORIZATION) {
        return true;
    }
    let Some(value) = single(headers, AUTHORIZATION) else {
        return false;
    };
    let secret = value.split_ascii_whitespace().nth(1).unwrap_or(value);
    !bool::from(secret.as_bytes().ct_eq(token.as_bytes()))
        && !bool::from(
            value
                .as_bytes()
                .ct_eq(headers[PROXY_AUTHORIZATION].as_bytes()),
        )
}

fn has_body(headers: &HeaderMap) -> bool {
    headers.contains_key(TRANSFER_ENCODING)
        || headers.contains_key(CONTENT_LENGTH) && !is(headers, CONTENT_LENGTH, "0")
}

fn single(headers: &HeaderMap, name: HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(first)
}

fn is(headers: &HeaderMap, name: HeaderName, value: &str) -> bool {
    single(headers, name).is_some_and(|s| s.eq_ignore_ascii_case(value))
}

fn strip_hops(headers: &mut HeaderMap, websocket: bool) -> Result<()> {
    let mut remove = Vec::new();
    let mut upgrade = false;
    for value in headers.get_all(CONNECTION) {
        for name in value.to_str()?.split(',') {
            let name = HeaderName::from_bytes(name.trim().as_bytes())?;
            ensure!(
                !matches!(
                    name,
                    HOST | CONTENT_LENGTH
                        | TRANSFER_ENCODING
                        | AUTHORIZATION
                        | PROXY_AUTHORIZATION
                        | ORIGIN
                ),
                "Invalid proxy connection header"
            );
            upgrade |= name == UPGRADE;
            remove.push(name);
        }
    }
    ensure!(upgrade == websocket, "Invalid proxy upgrade headers");
    for name in remove {
        headers.remove(name);
    }
    for name in [CONNECTION, UPGRADE, TE, TRAILER, EXPECT] {
        headers.remove(name);
    }
    headers.remove("keep-alive");
    headers.remove("proxy-connection");
    if websocket {
        headers.insert(CONNECTION, HeaderValue::from_static("Upgrade"));
        headers.insert(UPGRADE, HeaderValue::from_static("websocket"));
    }
    Ok(())
}
