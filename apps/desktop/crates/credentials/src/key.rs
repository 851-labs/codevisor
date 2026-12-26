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

#[cfg(any(target_os = "macos", test))]
impl Key {
    pub(super) fn preview(&self) -> bool {
        self.account.starts_with("previews-v1-")
    }
}

impl Profile {
    pub fn new(dir: &Path) -> Self {
        let profile = absolute(dir)
            .ok()
            .map(|path| profile_id(path.components().as_path()));
        Self(profile)
    }

    #[cfg(target_os = "macos")]
    pub fn legacy_alias(dir: &Path) -> Option<Self> {
        for alias in ["/tmp", "/var"] {
            let Ok(link) = std::fs::read_link(alias) else {
                continue;
            };
            let target = Path::new("/").join(link);
            if target != Path::new("/private").join(&alias[1..]) {
                continue;
            }
            if let Ok(rest) = dir.strip_prefix(target) {
                return Some(Self::new(&Path::new(alias).join(rest)));
            }
        }
        None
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

    pub(super) fn previews(&self) -> Result<Key> {
        let id = self.0.context("Invalid credential profile directory")?;
        Ok(Key {
            service: SERVICE,
            account: format!("previews-v1-{}", hex::encode(id)),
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
