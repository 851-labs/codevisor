use crate::identity::Identity;
use anyhow::Result;
use desktop_core::Client;
use desktop_relay::{Config, Machine, Relay, ServerIdentity};
use std::sync::Arc;
use tokio::sync::{OnceCell, OwnedMutexGuard, oneshot, watch};

pub(super) struct Endpoint {
    pub config: Config,
    pub direct: bool,
    identity: Arc<Identity>,
    bound: OnceCell<Binding>,
}

struct Binding {
    relay: Arc<Relay>,
    exclusive: OwnedMutexGuard<()>,
}

pub(crate) struct Connection {
    pub client: Client,
    pub proof: Proof,
    _lease: oneshot::Sender<()>,
}

pub(crate) struct Proof {
    pub identity: ServerIdentity,
    pub rejected: watch::Receiver<bool>,
}

impl Proof {
    pub fn valid(&self) -> bool {
        !*self.rejected.borrow()
    }
}

impl Connection {
    pub(super) fn new(
        address: &str,
        token: String,
        proof: Proof,
        lease: oneshot::Sender<()>,
    ) -> Result<Self> {
        Ok(Self {
            client: Client::remote(address, token)?,
            proof,
            _lease: lease,
        })
    }
}

impl Endpoint {
    pub fn new(identity: Arc<Identity>, config: Config, direct: bool) -> Self {
        Self {
            identity,
            config,
            direct,
            bound: OnceCell::new(),
        }
    }

    pub async fn connect(self: Arc<Self>, machine: Machine, pin: &str) -> Result<Connection> {
        let binding = self.bound.get_or_try_init(|| self.bind()).await?;
        let bridge = binding.relay.connect(machine, pin).await?;
        let (lease, closed) = oneshot::channel();
        let proof = Proof {
            identity: bridge.identity().clone(),
            rejected: bridge.identity_rejected(),
        };
        let connection =
            Connection::new(bridge.base_url(), bridge.token().to_owned(), proof, lease);
        desktop_core::spawn(async move {
            let _ = closed.await;
            bridge.shutdown().await;
            drop(self);
        });
        connection
    }

    pub fn network_changed(self: &Arc<Self>) {
        if self.bound.initialized() {
            let endpoint = self.clone();
            desktop_core::spawn(async move {
                if let Some(binding) = endpoint.bound.get() {
                    binding.relay.network_changed().await;
                }
            });
        }
    }

    async fn bind(&self) -> Result<Binding> {
        let exclusive = self.identity.binding.clone().lock_owned().await;
        let relay = self
            .identity
            .relay
            .bind_shared(self.config.clone(), self.direct)
            .await?;
        Ok(Binding { relay, exclusive })
    }
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        if let Some(Binding { relay, exclusive }) = self.bound.take() {
            desktop_core::spawn(async move {
                relay.shutdown().await;
                drop(exclusive);
            });
        }
    }
}
