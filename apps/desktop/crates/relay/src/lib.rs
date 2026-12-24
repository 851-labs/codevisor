mod bridge;
mod byte_stream;
mod channel;
mod crypto;
mod http;
mod proxy;
mod socket;
mod trust;
mod wire;

pub use bridge::Bridge;
pub use http::ServerIdentity;

use anyhow::{Context, Result, ensure};
use aws_lc_rs::agreement::{PrivateKey, X25519};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use codevisor_net::{NetAddr, NetConfig, NetEndpoint, PathPolicy, RelaySpec};
use serde::Deserialize;
use std::{fmt, sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, watch},
    time::timeout,
};
use url::Url;
use zeroize::Zeroizing;

#[derive(Debug)]
pub enum IdentityMismatch {
    Key,
    Device,
    Server,
    InvalidInfo,
}

impl fmt::Display for IdentityMismatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Key => "Machine key changed. Verify it before reconnecting.",
            Self::Device => "Wrong Cloud device",
            Self::Server => "Wrong Codevisor server",
            Self::InvalidInfo => "Invalid machine identity",
        })
    }
}

impl std::error::Error for IdentityMismatch {}

#[derive(Clone, Deserialize, Eq, PartialEq)]
pub struct Config {
    #[serde(default)]
    tunnel: String,
    #[serde(default)]
    relays: Vec<RelayInfo>,
}

impl Config {
    pub fn enabled(&self, allow_direct_paths: bool) -> bool {
        self.tunnel == "on"
            && (allow_direct_paths || !self.relays.is_empty())
            && self.relays.iter().all(|relay| relay.url.0.is_some())
    }
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(from = "String")]
struct RelayOrigin(Option<String>);

impl From<String> for RelayOrigin {
    fn from(value: String) -> Self {
        Self(relay_url(&value).ok())
    }
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
struct RelayInfo {
    url: RelayOrigin,
    quic_port: Option<u16>,
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub device_id: String,
    server_id: Option<String>,
    public_key: String,
    pub online: bool,
    tunnel: Option<Address>,
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Address {
    endpoint_id: String,
    relay_url: Option<RelayOrigin>,
    direct_addrs: Vec<String>,
}

impl Address {
    fn permitted(&self, relays: &[RelayInfo], direct: bool) -> bool {
        match &self.relay_url {
            Some(url) => url.0.is_some() && relays.iter().any(|r| &r.url == url),
            None => direct && !self.direct_addrs.is_empty(),
        }
    }
}

pub struct Device {
    key: PrivateKey,
    seed: Zeroizing<[u8; 32]>,
    hello: Vec<u8>,
    public: String,
}

pub struct Relay {
    device: Arc<Device>,
    endpoint: NetEndpoint,
    relays: Vec<RelayInfo>,
    direct: bool,
}

impl Device {
    pub fn new(device_id: &str, name: &str, secret: &[u8]) -> Result<Self> {
        ensure!(
            !device_id.is_empty() && secret.len() == 32,
            "Invalid app identity"
        );
        let key = PrivateKey::from_private_key(&X25519, secret)?;
        let public = B64.encode(key.compute_public_key()?.as_ref());
        let os = match std::env::consts::OS {
            "macos" => "macOS",
            "windows" => "Windows",
            "linux" => "Linux",
            other => other,
        };
        let hello = serde_json::to_vec(&serde_json::json!({
            "t":"hello","protocol":2,
            "device":{"kind":"app","deviceId":device_id,"name":name,
            "os":os,"publicKey":public}
        }))?;
        Ok(Self {
            key,
            public,
            hello,
            seed: crypto::seed(secret)?,
        })
    }

    pub fn public_key(&self) -> String {
        self.public.clone()
    }
    pub fn endpoint_id(&self) -> String {
        codevisor_net::endpoint_id_for(&self.seed)
    }

    pub async fn bind(self, config: Config, allow_direct_paths: bool) -> Result<Arc<Relay>> {
        Arc::new(self).bind_shared(config, allow_direct_paths).await
    }

    pub async fn bind_shared(
        self: &Arc<Self>,
        config: Config,
        allow_direct_paths: bool,
    ) -> Result<Arc<Relay>> {
        ensure!(config.tunnel == "on", "Machine tunnels are disabled");
        let relays = config
            .relays
            .iter()
            .map(|r| {
                Ok(RelaySpec {
                    url: r.url.0.clone().context("Invalid relay origin")?,
                    quic_port: r.quic_port,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        ensure!(
            allow_direct_paths || !relays.is_empty(),
            "No cloud relays available"
        );
        let endpoint = NetEndpoint::bind(NetConfig {
            secret_key: *self.seed,
            relays,
            trust_anchors_pem: trust::anchors().await?,
            bind_addrs: vec![],
            path_policy: if allow_direct_paths {
                PathPolicy::Auto
            } else {
                PathPolicy::RelayOnly
            },
            alpns: vec![],
        })
        .await?;
        Ok(Arc::new(Relay {
            device: self.clone(),
            endpoint,
            relays: config.relays,
            direct: allow_direct_paths,
        }))
    }
}

impl Relay {
    pub async fn connect(
        self: &Arc<Self>,
        machine: Machine,
        pinned_public_key: &str,
    ) -> Result<Bridge> {
        let peer = machine.verify(pinned_public_key, &self.relays, self.direct)?;
        let (session, identity) = self.discover(&peer).await?;
        let target = Arc::new(Target {
            relay: self.clone(),
            peer,
            session: Mutex::new(Some(session)),
            identity,
            rejected: watch::channel(false).0,
        });
        Bridge::start(target).await
    }

    async fn discover(
        self: &Arc<Self>,
        peer: &Peer,
    ) -> Result<(Arc<channel::Session>, ServerIdentity)> {
        let session = timeout(Duration::from_secs(15), channel::Session::dial(self, peer))
            .await
            .context("Machine connection timed out")??;
        let identity = timeout(Duration::from_secs(6), http::probe(&session, peer))
            .await
            .context("Machine verification timed out")??;
        Ok((session, identity))
    }

    pub async fn network_changed(&self) {
        self.endpoint.network_change().await
    }

    pub async fn shutdown(&self) {
        self.endpoint.close().await
    }
}

fn relay_url(value: &str) -> Result<String> {
    let mut url = Url::parse(value)?;
    ensure!(
        url.scheme() == "https"
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path() == "/",
        "Invalid relay origin"
    );
    if let Some(domain) = url
        .domain()
        .and_then(|s| s.strip_suffix('.'))
        .map(str::to_owned)
    {
        url.set_host(Some(&domain))?;
    }
    Ok(url.to_string())
}

struct Peer {
    id: String,
    server_id: Option<String>,
    key: [u8; 32],
    addr: NetAddr,
}

impl Machine {
    pub fn public_key(&self) -> &str {
        &self.public_key
    }

    pub fn server_id(&self) -> Option<&str> {
        self.server_id.as_deref()
    }

    pub fn has_route(&self, config: &Config, allow_direct_paths: bool) -> bool {
        self.tunnel
            .as_ref()
            .is_some_and(|address| address.permitted(&config.relays, allow_direct_paths))
    }

    fn verify(self, pin: &str, relays: &[RelayInfo], direct: bool) -> Result<Peer> {
        ensure!(
            self.online && !self.device_id.is_empty(),
            "Machine is offline"
        );
        ensure!(self.public_key == pin, IdentityMismatch::Key);
        let key = B64
            .decode(pin)?
            .try_into()
            .ok()
            .context("Invalid machine key")?;
        let addr = self
            .tunnel
            .context("Machine has no tunnel. Update Codevisor on it.")?;
        ensure!(addr.permitted(relays, direct), "No permitted machine route");
        Ok(Peer {
            id: self.device_id,
            server_id: self.server_id,
            key,
            addr: NetAddr {
                endpoint_id: addr.endpoint_id,
                relay_url: addr.relay_url.and_then(|url| url.0),
                direct_addrs: if direct { addr.direct_addrs } else { vec![] },
            },
        })
    }
}

struct Target {
    relay: Arc<Relay>,
    peer: Peer,
    session: Mutex<Option<Arc<channel::Session>>>,
    identity: ServerIdentity,
    rejected: watch::Sender<bool>,
}

impl Target {
    async fn session(&self) -> Result<Arc<channel::Session>> {
        let mut slot = self.session.lock().await;
        if let Some(session) = slot.as_ref().filter(|s| s.alive()) {
            return Ok(session.clone());
        }
        let session = self
            .identity
            .redial(&self.rejected, self.relay.discover(&self.peer))
            .await?;
        *slot = Some(session.clone());
        Ok(session)
    }
}

impl ServerIdentity {
    async fn redial<T>(
        &self,
        rejected: &watch::Sender<bool>,
        discovery: impl Future<Output = Result<(T, Self)>>,
    ) -> Result<T> {
        ensure!(!*rejected.borrow(), IdentityMismatch::Server);
        discovery
            .await
            .and_then(|(session, identity)| {
                ensure!(&identity == self, IdentityMismatch::Server);
                Ok(session)
            })
            .inspect_err(|error| {
                if error.is::<IdentityMismatch>() {
                    rejected.send_replace(true);
                }
            })
    }
}

#[cfg(test)]
mod local;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn a_bridge_can_redial_after_transport_loss_but_stops_on_a_change_of_identity() {
        let identity = |instance: &str| -> ServerIdentity {
            serde_json::from_value(json!({
                "id":"server", "cloudDeviceId":"cloud", "machineId":instance
            }))
            .unwrap()
        };
        let first = identity("original");
        let (rejected, signal) = watch::channel(false);
        let lost = async { anyhow::bail!("response lost") };
        assert!(first.redial::<()>(&rejected, lost).await.is_err());
        assert!(!*signal.borrow());
        first
            .redial(&rejected, async { Ok(((), identity("original"))) })
            .await
            .unwrap();
        let changed = async { Ok(((), identity("replacement"))) };
        assert!(
            first
                .redial(&rejected, changed)
                .await
                .is_err_and(|error| error.is::<IdentityMismatch>())
        );
        assert!(*signal.borrow());
        assert!(
            first
                .redial::<()>(&rejected, async { panic!("dial after rejection") })
                .await
                .is_err()
        );
    }

    #[test]
    fn only_routes_to_a_pinned_online_machine_on_permitted_paths() {
        let pin = B64.encode([42; 32]);
        let mut entry = json!({
            "deviceId":"id","publicKey":pin,"online":true,
            "tunnel":{"endpointId":"endpoint","relayUrl":"https://relay.invalid./","directAddrs":["127.0.0.1:1"]}
        });
        let relays = [RelayInfo {
            url: RelayOrigin::from("https://relay.invalid/".to_owned()),
            quic_port: None,
        }];
        let target = |entry: &serde_json::Value, pin: &str, direct| {
            serde_json::from_value::<Machine>(entry.clone())
                .unwrap()
                .verify(pin, &relays, direct)
        };
        assert!(
            target(&entry, &B64.encode([7; 32]), true)
                .is_err_and(|error| error.is::<IdentityMismatch>())
        );
        let relay = target(&entry, &pin, false).unwrap();
        assert!(relay.addr.direct_addrs.is_empty());
        assert_eq!(
            relay.addr.relay_url.as_deref(),
            Some("https://relay.invalid/")
        );
        entry["tunnel"]["relayUrl"] = json!("https://unknown.invalid/");
        assert!(target(&entry, &pin, true).is_err());
        entry["tunnel"]["relayUrl"] = json!("http://relay.invalid/");
        assert!(target(&entry, &pin, true).is_err());
        entry["tunnel"]["relayUrl"] = json!(null);
        assert!(target(&entry, &pin, false).is_err());
        assert_eq!(
            target(&entry, &pin, true).unwrap().addr.direct_addrs,
            ["127.0.0.1:1"]
        );
        entry["online"] = json!(false);
        assert!(target(&entry, &pin, true).is_err_and(|error| !error.is::<IdentityMismatch>()));
    }
}
