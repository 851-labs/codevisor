//! The one endpoint of this app in its network, for what it looks at and what it
//! shares. A relay knows an endpoint by its key, so two of them with the same
//! key would take each other's place there.
//!
//! The Cloud worker says who this device is and which relays carry it. Without
//! an account the key is made up for as long as the program runs, and only
//! direct addresses work. The key never leaves this library.
use super::*;
use codevisor_net::{RelaySpec, endpoint_id_for};
use std::sync::{LazyLock, Mutex, MutexGuard};
use tokio::{
    runtime::{Builder, Runtime},
    sync::{Notify, oneshot},
};

static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("codevisor-screen")
        .enable_all()
        .build()
        .expect("no network runtime")
});

pub fn runtime() -> &'static Runtime {
    &RUNTIME
}

#[derive(Clone, PartialEq)]
struct Identity {
    key: [u8; 32],
    relays: Vec<(String, Option<u16>)>,
}

static IDENTITY: LazyLock<Mutex<Identity>> = LazyLock::new(|| Mutex::new(made_up()));
static CURRENT: LazyLock<tokio::sync::Mutex<Option<Arc<Network>>>> = LazyLock::new(Default::default);

fn made_up() -> Identity {
    Identity {
        key: generate_secret_key(),
        relays: vec![],
    }
}

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(|broken| broken.into_inner())
}

/// 32 bytes of the key, then `[{"url","quicPort"}]` of the relays. Nothing at all forgets them.
pub fn identify(input: &[u8]) -> Result<()> {
    let next = if input.is_empty() {
        // A key that was made up stays, so that signing out twice changes nothing.
        if lock(&IDENTITY).relays.is_empty() {
            return Ok(());
        }
        made_up()
    } else {
        let (key, rest) = input.split_first_chunk::<32>().context("no key")?;
        let said: Value = serde_json::from_slice(rest)?;
        let relays = said.as_array().into_iter().flatten().take(16);
        Identity {
            key: *key,
            relays: relays
                .map(|relay| {
                    let port = relay["quicPort"].as_u64().and_then(|p| u16::try_from(p).ok());
                    Ok((field(relay, "url")?.to_owned(), port))
                })
                .collect::<Result<_>>()?,
        }
    };
    if *lock(&IDENTITY) == next {
        return Ok(());
    }
    *lock(&IDENTITY) = next;
    // The first viewer shouldn't wait until a relay has answered.
    runtime().spawn(async {
        if let Ok(network) = current().await {
            let _ = network.endpoint.online(Duration::from_secs(10)).await;
        }
    });
    Ok(())
}

/// The relays of a development cloud have a certificate of their own.
fn anchors() -> Vec<String> {
    let file = std::env::var("CODEVISOR_NET_CA_FILE").ok();
    file.and_then(|path| std::fs::read_to_string(path).ok()).into_iter().collect()
}

/// What others know this app by.
pub fn endpoint_id() -> String {
    endpoint_id_for(&lock(&IDENTITY).key)
}

/// Another network, or the computer has slept. Connections look for their ways again.
pub fn changed() {
    runtime().spawn(async {
        let network = CURRENT.lock().await.clone();
        if let Some(network) = network {
            network.endpoint.network_change().await;
        }
    });
}

pub struct Network {
    pub endpoint: NetEndpoint,
    pub key: SigningKey,
    identity: Identity,
    retired: Notify,
}

impl Network {
    async fn bind(identity: Identity, base: NetConfig) -> Result<Arc<Self>> {
        let relays = identity.relays.iter().cloned();
        let endpoint = NetEndpoint::bind(NetConfig {
            secret_key: identity.key,
            relays: relays.map(|(url, quic_port)| RelaySpec { url, quic_port }).collect(),
            trust_anchors_pem: [base.trust_anchors_pem, anchors()].concat(),
            ..base
        })
        .await?;
        let network = Arc::new(Self {
            endpoint,
            key: SigningKey::from_bytes(&identity.key),
            identity,
            retired: Notify::new(),
        });
        tokio::spawn(visitors(network.clone()));
        Ok(network)
    }

    /// Where others reach this app. A relay needs a moment after the start.
    pub async fn address(&self) -> NetAddr {
        let addr = self.endpoint.addr();
        let waits = addr.relay_url.is_none() && !self.identity.relays.is_empty();
        if waits || addr.direct_addrs.is_empty() {
            let _ = self.endpoint.online(Duration::from_secs(2)).await;
            return self.endpoint.addr();
        }
        addr
    }
}

/// With the identity of this moment. Who uses an older one keeps it until the end.
pub async fn current() -> Result<Arc<Network>> {
    let mut current = CURRENT.lock().await;
    let identity = lock(&IDENTITY).clone();
    if let Some(network) = current.as_ref().filter(|n| n.identity == identity) {
        return Ok(network.clone());
    }
    let next = Network::bind(identity, config()).await?;
    if let Some(old) = current.replace(next.clone()) {
        old.retired.notify_one();
        tokio::spawn(async move {
            while Arc::strong_count(&old) > 1 {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            old.endpoint.close().await;
        });
    }
    Ok(next)
}

static MIRROR: tokio::sync::OnceCell<Arc<Network>> = tokio::sync::OnceCell::const_new();

/// For a look at what this app shares itself, such as the app that an agent uses on this computer. An endpoint can't
/// connect to itself, so that viewer has another one, which no relay knows.
pub async fn mirror() -> Result<Arc<Network>> {
    MIRROR.get_or_try_init(|| Network::bind(made_up(), config())).await.cloned()
}

/// Somebody who connected, with the first thing they said.
pub struct Visitor {
    pub connection: NetConnection,
    pub control: MessageStream,
    pub hello: Vec<u8>,
}

struct Waiting {
    viewer: String,
    token: String,
    hand_over: oneshot::Sender<Visitor>,
}
static WAITING: LazyLock<Mutex<Vec<Waiting>>> = LazyLock::new(Default::default);

/// Waits for the viewer who knows the token. The same app may look at a desktop and at a simulator.
pub fn expect(viewer: &str, token: &str) -> oneshot::Receiver<Visitor> {
    let (hand_over, visitor) = oneshot::channel();
    let mut waiting = lock(&WAITING);
    waiting.retain(|w| !w.hand_over.is_closed());
    waiting.push(Waiting {
        viewer: viewer.to_owned(),
        token: token.to_owned(),
        hand_over,
    });
    visitor
}

fn claim(viewer: &str, hello: &[u8]) -> Option<oneshot::Sender<Visitor>> {
    let token = std::str::from_utf8(hello.strip_prefix(&[1])?).ok()?;
    let mut waiting = lock(&WAITING);
    waiting.retain(|w| !w.hand_over.is_closed());
    let found = waiting.iter().position(|w| {
        w.viewer.eq_ignore_ascii_case(viewer) && w.token.len() == token.len()
            && w.token.bytes().zip(token.bytes()).fold(0, |wrong, (a, b)| wrong | (a ^ b)) == 0
    })?;
    Some(waiting.swap_remove(found).hand_over)
}

async fn visitors(network: Arc<Network>) {
    loop {
        let visitor = tokio::select! {
            visitor = network.endpoint.accept() => visitor,
            _ = network.retired.notified() => return,
        };
        match visitor {
            Ok(Some(connection)) => tokio::spawn(receive(connection)),
            Ok(None) => return,
            Err(_) => continue,
        };
    }
}

async fn receive(connection: NetConnection) {
    let viewer = connection.remote_id();
    let expected = lock(&WAITING).iter().any(|w| w.viewer.eq_ignore_ascii_case(&viewer));
    if !expected {
        return connection.close(0, "Unexpected viewer");
    }
    let hello = timeout(Duration::from_secs(10), async {
        let control = connection.accept_message_stream().await?;
        let hello = control.recv().await?.context("no hello")?.payload.to_vec();
        Ok::<_, anyhow::Error>((control, hello))
    });
    let Ok(Ok((control, hello))) = hello.await else {
        return connection.close(0, "No hello");
    };
    match claim(&viewer, &hello) {
        Some(hand_over) => {
            let _ = hand_over.send(Visitor { connection, control, hello });
        }
        None => connection.close(0, "Screen sharing ended"),
    }
}

#[cfg(test)]
pub async fn local() -> Result<Arc<Network>> {
    Network::bind(
        made_up(),
        NetConfig {
            bind_addrs: vec!["127.0.0.1:0".into()],
            path_policy: PathPolicy::DirectOnly,
            ..config()
        },
    )
    .await
}

/// Like a computer behind a router that lets nothing direct through.
#[cfg(test)]
pub async fn behind_relay(url: &str, quic_port: u16, anchor: &str) -> Result<Arc<Network>> {
    let identity = Identity { relays: vec![(url.to_owned(), Some(quic_port))], ..made_up() };
    let base = NetConfig {
        path_policy: PathPolicy::RelayOnly,
        trust_anchors_pem: vec![anchor.to_owned()],
        ..config()
    };
    Network::bind(identity, base).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_viewer_with_the_token_is_let_in() {
        let mut desktop = expect("ab", "first");
        let _simulator = expect("ab", "other");
        assert!(claim("ab", b"\x01wrong").is_none());
        assert!(claim("cd", b"\x01first").is_none());
        assert!(claim("ab", b"first").is_none());
        assert!(claim("AB", b"\x01first").is_some());
        assert!(claim("ab", b"\x01first").is_none());
        assert!(desktop.try_recv().is_err());
    }
}
