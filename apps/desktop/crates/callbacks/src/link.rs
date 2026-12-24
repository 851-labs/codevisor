use percent_encoding::percent_decode_str;
use std::borrow::Cow;

pub(super) const PREFIX: &str = "codevisor-dev-";
pub(super) const SCHEME_BYTES: usize = 5;
const PLUGIN_HOST: &str = "plugin-oauth";
const MAX_VALUE: usize = 8192;
pub(super) const MAX_URL: usize = MAX_VALUE * 3 + 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    CloudAuth,
    PluginOAuth,
    SignedIn,
}

pub enum PluginResponse<'a> {
    Authorized(Cow<'a, str>),
    Denied,
}

pub fn valid_scheme(scheme: &str) -> bool {
    matches!(scheme, "codevisor" | "codevisor-dev") || rust_scheme(scheme)
}

pub fn classify(url: &str, scheme: &str) -> Option<Kind> {
    let (host, query) = destination(url, scheme)?;
    match host {
        "cloud-auth" if cloud(query?) => Some(Kind::CloudAuth),
        PLUGIN_HOST => plugin(query?, scheme).map(|_| Kind::PluginOAuth),
        "signed-in" if query.is_none() => Some(Kind::SignedIn),
        _ => None,
    }
}

pub fn plugin_response<'a>(
    url: &'a str,
    scheme: &str,
    expected_state: &str,
) -> Option<PluginResponse<'a>> {
    let (PLUGIN_HOST, Some(query)) = destination(url, scheme)? else {
        return None;
    };
    let (state, response) = plugin(query, scheme)?;
    (state == expected_state).then_some(response)
}

pub(super) fn rust_scheme(scheme: &str) -> bool {
    scheme
        .strip_prefix(PREFIX)
        .is_some_and(|hash| lower_hex(hash, SCHEME_BYTES * 2))
}

pub(super) fn lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn destination<'a>(url: &'a str, scheme: &str) -> Option<(&'a str, Option<&'a str>)> {
    if url.len() > MAX_URL || !valid_scheme(scheme) {
        return None;
    }
    let tail = url.strip_prefix(scheme)?.strip_prefix("://")?;
    let (host, query) = tail
        .split_once('?')
        .map_or((tail, None), |(h, q)| (h, Some(q)));
    Some((host.strip_suffix('/').unwrap_or(host), query))
}

fn cloud(query: &str) -> bool {
    matches!(
        query,
        "error=sign_in_failed" | "error=session_expired" | "error=link_failed"
    ) || query.strip_prefix("ott=").and_then(token).is_some()
}

fn plugin<'a>(query: &'a str, scheme: &str) -> Option<(&'a str, PluginResponse<'a>)> {
    let mut state = None;
    let mut response = None;
    let mut description = false;
    for field in query.split('&') {
        match field.split_once('=')? {
            ("state", value) if state.is_none() && crate::state::valid_return(value, scheme) => {
                state = Some(value)
            }
            ("code", value) if response.is_none() => {
                response = Some(PluginResponse::Authorized(token(value)?))
            }
            ("error", value) if response.is_none() && token(value).is_some() => {
                response = Some(PluginResponse::Denied)
            }
            ("error_description", value) if !description && message(value) => description = true,
            _ => return None,
        }
    }

    match response? {
        PluginResponse::Authorized(_) if description => None,
        response => Some((state?, response)),
    }
}

fn token(raw: &str) -> Option<Cow<'_, str>> {
    if raw.contains('+') {
        return None;
    }
    let value = decode(raw)?;
    value.bytes().all(|b| b.is_ascii_graphic()).then_some(value)
}

fn message(raw: &str) -> bool {
    decode(raw).is_some_and(|value| !value.chars().any(char::is_control))
}

fn decode(raw: &str) -> Option<Cow<'_, str>> {
    if !encoded(raw) {
        return None;
    }
    let value = percent_decode_str(raw).decode_utf8().ok()?;
    (value.len() <= MAX_VALUE).then_some(value)
}

fn encoded(raw: &str) -> bool {
    !raw.is_empty()
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.!~*'()+%".contains(&b))
        && raw
            .as_bytes()
            .split(|&b| b == b'%')
            .skip(1)
            .all(|s| matches!(s, [hi, lo, ..] if hi.is_ascii_hexdigit() && lo.is_ascii_hexdigit()))
}
