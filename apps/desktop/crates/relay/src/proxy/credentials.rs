use crate::http::Body;
use anyhow::{Result, ensure};
use aws_lc_rs::digest::{Digest, SHA256, digest};
use base64::{Engine, engine::general_purpose::STANDARD};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Response, StatusCode,
    header::{CACHE_CONTROL, HeaderValue},
};
use serde::Deserialize;
use subtle::ConstantTimeEq;
use tokio::sync::watch;
use zeroize::Zeroizing;

const MAX_SESSION_BYTES: usize = 4096;

pub(crate) struct Credentials(watch::Sender<Option<Digest>>);

#[derive(Clone)]
pub(super) struct Lease {
    fingerprint: Digest,
    change: watch::Receiver<Option<Digest>>,
}

impl Default for Credentials {
    fn default() -> Self {
        Self(watch::channel(None).0)
    }
}

impl Credentials {
    pub async fn register(&self, response: Response<Body>) -> Result<Response<Body>> {
        if !response.status().is_success() {
            return Ok(response);
        }
        ensure!(
            matches!(response.status(), StatusCode::CREATED | StatusCode::OK),
            "Invalid browser session status"
        );
        let (mut parts, body) = response.into_parts();
        let bytes = Limited::new(body, MAX_SESSION_BYTES)
            .collect()
            .await
            .map_err(|_| anyhow::anyhow!("Invalid browser session response"))?
            .to_bytes();
        let fingerprint = fingerprint(&bytes)?;
        parts
            .headers
            .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        self.0.send_if_modified(|current| {
            if matches_digest(*current, fingerprint) {
                return false;
            }
            *current = Some(fingerprint);
            true
        });
        let body = Full::new(bytes)
            .map_err(|never| match never {})
            .boxed_unsync();
        Ok(Response::from_parts(parts, body))
    }

    pub(super) fn authorize(&self, value: &HeaderValue) -> Option<Lease> {
        let fingerprint = digest(&SHA256, value.as_bytes());
        let change = self.0.subscribe();
        let valid = matches_digest(*change.borrow(), fingerprint);
        valid.then_some(Lease {
            fingerprint,
            change,
        })
    }

    pub(super) fn reject(&self, lease: &Lease) {
        self.0.send_if_modified(|current| {
            if !matches_digest(*current, lease.fingerprint) {
                return false;
            }
            *current = None;
            true
        });
    }
}

impl Lease {
    pub async fn revoked(&mut self) {
        let _ = self.change.changed().await;
    }
}

fn matches_digest(current: Option<Digest>, candidate: Digest) -> bool {
    current.is_some_and(|known| bool::from(known.as_ref().ct_eq(candidate.as_ref())))
}

fn fingerprint(body: &[u8]) -> Result<Digest> {
    #[derive(Deserialize)]
    struct Login<'a> {
        username: &'a str,
        password: &'a str,
    }
    let Login { username, password } = serde_json::from_slice(body)?;
    let valid = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic());
    ensure!(
        valid(username) && !username.contains(':') && valid(password),
        "Invalid browser proxy credential"
    );
    let pair = Zeroizing::new(format!("{username}:{password}"));
    let mut header = Zeroizing::new(String::with_capacity(6 + pair.len().div_ceil(3) * 4));
    header.push_str("Basic ");
    STANDARD.encode_string(pair.as_bytes(), &mut header);
    Ok(digest(&SHA256, header.as_bytes()))
}
