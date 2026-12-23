use crate::Kind;
use anyhow::{Context, Result, anyhow, ensure};
use sha2::{Digest, Sha256};
use std::path::{Path, absolute};
use url::{Host, Url};

const SERVICE: &str = "com.851labs.Codevisor.Rust.Alpha.credentials.v1";
const INVALID_ORIGIN: &str = "Expected a valid server origin for credentials";

#[derive(Clone)]
pub(super) struct Profile(Option<[u8; 32]>);

#[derive(PartialEq, Eq, Hash)]
pub(super) struct Key {
    pub service: &'static str,
    pub account: String,
}

impl Profile {
    pub fn new(dir: &Path) -> Self {
        let profile = absolute(dir)
            .ok()
            .map(|path| profile_id(path.components().as_path()));
        Self(profile)
    }

    pub fn key(&self, kind: Kind, origin: &str) -> Result<Key> {
        let profile = self.0.context("Invalid credential profile directory")?;
        let origin = server_origin(kind, origin)?;
        let purpose = match kind {
            Kind::Cloud => "cloud",
            Kind::Device => "device",
            Kind::Direct => "direct",
        };
        let id = Sha256::new()
            .chain_update(profile)
            .chain_update(origin)
            .finalize();
        Ok(Key {
            service: SERVICE,
            account: format!("{purpose}-{}", hex::encode(id)),
        })
    }
}

#[cfg(unix)]
fn profile_id(path: &Path) -> [u8; 32] {
    use std::os::unix::ffi::OsStrExt;
    Sha256::digest(path.as_os_str().as_bytes()).into()
}

#[cfg(windows)]
fn profile_id(path: &Path) -> [u8; 32] {
    use std::os::windows::ffi::OsStrExt;
    let mut hash = Sha256::new();
    for unit in path.as_os_str().encode_wide() {
        hash.update(unit.to_le_bytes());
    }
    hash.finalize().into()
}

fn server_origin(kind: Kind, input: &str) -> Result<String> {
    let input = input.trim_matches(' ');
    let url = Url::parse(input).map_err(|_| anyhow!(INVALID_ORIGIN))?;
    ensure!(has_only_authority(input, url.scheme()), INVALID_ORIGIN);
    ensure!(
        allowed_server(kind, &url) && url.port() != Some(0),
        INVALID_ORIGIN
    );
    Ok(url.origin().ascii_serialization())
}

fn allowed_server(kind: Kind, url: &Url) -> bool {
    if kind == Kind::Device && url.scheme() != "https" {
        return false;
    }
    match (url.scheme(), url.host()) {
        ("https", Some(Host::Domain(name))) => valid_hostname(name),
        ("https", Some(_)) => true,
        ("http", Some(Host::Domain("localhost"))) => true,
        ("http", Some(Host::Ipv6(ip))) => ip.is_loopback(),
        ("http", Some(Host::Ipv4(ip))) => match kind {
            Kind::Cloud | Kind::Device => ip == std::net::Ipv4Addr::LOCALHOST,
            Kind::Direct => ip.is_loopback(),
        },
        _ => false,
    }
}

fn valid_hostname(name: &str) -> bool {
    let host = name.strip_suffix('.').unwrap_or(name);
    host.split('.').all(|label| {
        !label.is_empty()
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    })
}

// URL parsing alone normalizes away empty userinfo, dot segments and backslashes.
fn has_only_authority(input: &str, parsed_scheme: &str) -> bool {
    let Some((scheme, authority)) = input.split_once("://") else {
        return false;
    };
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    scheme.eq_ignore_ascii_case(parsed_scheme)
        && !authority.is_empty()
        && !authority.ends_with(':')
        && !authority.contains(['/', '\\', '@', '?', '#'])
        && !input.chars().any(char::is_control)
}
