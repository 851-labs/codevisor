use super::{Directory, Replacement, storage::Storage};
use anyhow::{Context, Result};
use desktop_account::DeviceIdentity;
use desktop_credentials::{Kind, Store};
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

#[derive(Clone, Serialize, Deserialize)]
pub struct SavedServer {
    pub name: String,
    pub machine_id: String,
    pub instance_id: Option<String>,
    pub needs_token: bool,
}

enum Action {
    Get(oneshot::Sender<Result<Option<String>>>),
    Device(oneshot::Sender<Result<DeviceIdentity>>),
    Save(Replacement, String, oneshot::Sender<Result<()>>),
    Forget(oneshot::Sender<Result<()>>),
}

struct Operation {
    origin: String,
    kind: Kind,
    action: Action,
}

#[derive(Clone)]
pub struct Credentials(mpsc::UnboundedSender<Operation>);

impl Credentials {
    pub(super) fn new(directory: Directory, storage: Storage) -> Result<(Self, JoinHandle<()>)> {
        let store = Store::new(directory.checked()?);
        let (send, mut pending) = mpsc::unbounded_channel::<Operation>();
        let worker = desktop_core::spawn(async move {
            while let Some(op) = pending.recv().await {
                if directory.checked().is_err() {
                    continue;
                }
                match op.action {
                    Action::Get(reply) => {
                        let _ = reply.send(store.get(op.kind, &op.origin).await);
                    }
                    Action::Device(reply) => {
                        let _ = reply.send(load_or_create_device(&store, &op.origin).await);
                    }
                    Action::Save(change, secret, reply) => {
                        let result = async {
                            storage.flush().await?;
                            directory.checked()?;
                            store.set(op.kind, &op.origin, &secret).await?;
                            storage.commit(change).await
                        }
                        .await;
                        let _ = reply.send(result);
                    }
                    Action::Forget(reply) => {
                        let result = async {
                            storage.flush().await?;
                            directory.checked()?;
                            store.delete(op.kind, &op.origin).await
                        }
                        .await;
                        let _ = reply.send(result);
                    }
                }
            }
        });
        Ok((Self(send), worker))
    }

    fn send<T: Send + 'static, A: FnOnce(oneshot::Sender<Result<T>>) -> Action>(
        &self,
        kind: Kind,
        origin: String,
        action: A,
    ) -> impl Future<Output = Result<T>> + Send + use<T, A> {
        let (reply, result) = oneshot::channel();
        let _ = self.0.send(Operation {
            kind,
            origin,
            action: action(reply),
        });
        async move { result.await.context("Credential store unavailable")? }
    }

    pub fn device(
        &self,
        origin: &str,
    ) -> impl Future<Output = Result<DeviceIdentity>> + Send + use<> {
        self.send(Kind::Device, origin.into(), Action::Device)
    }

    pub fn get(
        &self,
        kind: Kind,
        origin: &str,
    ) -> impl Future<Output = Result<Option<String>>> + Send + use<> {
        self.send(kind, origin.into(), Action::Get)
    }

    pub fn save(
        &self,
        change: Replacement,
        secret: String,
    ) -> impl Future<Output = Result<()>> + Send + use<> {
        self.send(change.kind(), change.origin.clone(), |reply| {
            Action::Save(change, secret, reply)
        })
    }

    pub fn forget(
        &self,
        kind: Kind,
        origin: String,
    ) -> impl Future<Output = Result<()>> + Send + use<> {
        self.send(kind, origin, Action::Forget)
    }
}

async fn load_or_create_device(store: &Store, origin: &str) -> Result<DeviceIdentity> {
    anyhow::ensure!(
        desktop_account::persistent_origin(origin),
        "Invalid device credential origin."
    );
    if let Some(credential) = store.get(Kind::Device, origin).await? {
        return DeviceIdentity::restore(credential);
    }
    let (identity, credential) = DeviceIdentity::mint()?;
    store.set(Kind::Device, origin, &credential).await?;
    Ok(identity)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sign_out_follows_pending_saves_even_after_the_login_view_closes() {
        let (send, mut receive) = mpsc::unbounded_channel();
        let vault = Credentials(send);
        let address = "https://example.invalid";
        let (change, _) = crate::profile::Preferences::default().replace_cloud(address.into());
        drop(vault.save(change, "temporary".into()));
        let deleting = vault.forget(Kind::Cloud, address.into());
        let read = vault.get(Kind::Direct, address);
        let save = receive.recv().await.unwrap();
        assert_eq!(save.kind, Kind::Cloud);
        assert!(matches!(save.action, Action::Save(_, _, _)));
        let delete = receive.recv().await.unwrap();
        assert_eq!(delete.origin, address);
        let Action::Forget(reply) = delete.action else {
            panic!()
        };
        reply.send(Ok(())).unwrap();
        deleting.await.unwrap();
        let load = receive.recv().await.unwrap();
        assert_eq!(load.kind, Kind::Direct);
        let Action::Get(reply) = load.action else {
            panic!()
        };
        reply.send(Ok(None)).unwrap();
        assert!(read.await.unwrap().is_none());
    }
}
