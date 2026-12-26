use super::{
    Command, Directory, PreviewStatus,
    disk::{self, Stored},
    library::{self, Library},
};
use anyhow::Result;
use desktop_credentials::{PreviewCipher, Store};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{mpsc, watch},
    time::{Instant, timeout_at},
};

struct Open {
    cipher: PreviewCipher,
    library: Library,
}

async fn io<T: Send + 'static>(
    directory: &Directory,
    operation: impl FnOnce(&Directory) -> Result<T> + Send + 'static,
) -> Result<T> {
    let directory = directory.clone();
    tokio::task::spawn_blocking(move || operation(&directory)).await?
}

const KEY_TIMEOUT: Duration = Duration::from_millis(1500);

async fn erase(directory: &Directory, store: &Store) -> Result<()> {
    match io(directory, disk::begin_cleanup).await {
        Ok(false) => (),
        Ok(true) => {
            directory.checked()?;
            tokio::time::timeout(KEY_TIMEOUT, store.delete_preview_key()).await??;
            io(directory, disk::finish_cleanup).await?;
        }
        Err(error) => {
            if io(directory, disk::recognized).await.unwrap_or(false) {
                directory.checked()?;
                let _ = tokio::time::timeout(KEY_TIMEOUT, store.delete_preview_key()).await;
            }
            return Err(error);
        }
    }
    Ok(())
}

impl Open {
    async fn unlock(directory: &Directory, store: &Store) -> Result<Self> {
        let stored = io(directory, disk::load).await?;
        if matches!(stored, Stored::Clearing) {
            erase(directory, store).await?;
        }
        directory.checked()?;
        let cipher = tokio::time::timeout(
            KEY_TIMEOUT,
            store.preview_cipher(|| disk::provision(directory)),
        )
        .await??;
        io(directory, move |directory| {
            let decoded = match stored {
                Stored::Sealed(bytes) => cipher
                    .open(bytes)
                    .ok()
                    .and_then(|data| serde_json::from_slice::<Library>(&data).ok()),
                _ => None,
            };
            let replace = decoded.is_none();
            let mut open = Self {
                cipher,
                library: decoded.unwrap_or_default(),
            };
            if open.library.trim(library::now()) || replace {
                open.save(directory)?;
            }
            Ok(open)
        })
        .await
    }

    fn save(&mut self, directory: &Directory) -> Result<()> {
        let sealed = self.cipher.seal(self.library.encode()?)?;
        disk::save(directory, &sealed)
    }
}

struct Worker {
    store: Store,
    directory: Directory,
    open: Option<Open>,
    status: watch::Sender<PreviewStatus>,
    flush: Option<Instant>,
}

impl Worker {
    async fn enable(&mut self) {
        self.status.send_replace(PreviewStatus::Opening);
        self.open = Open::unlock(&self.directory, &self.store).await.ok();
        self.status.send_replace(if self.open.is_some() {
            PreviewStatus::Ready
        } else {
            PreviewStatus::Unavailable
        });
    }

    async fn clear(&mut self) -> Result<()> {
        self.open = None;
        self.flush = None;
        self.status.send_replace(PreviewStatus::Clearing);
        let result = erase(&self.directory, &self.store).await;
        self.status.send_replace(if result.is_ok() {
            PreviewStatus::Off
        } else {
            PreviewStatus::CleanupFailed
        });
        result
    }

    async fn save(&mut self) {
        self.flush = None;
        if let Some(mut open) = self.open.take() {
            self.open = io(&self.directory, move |directory| {
                open.library.trim(library::now());
                open.save(directory)?;
                Ok(open)
            })
            .await
            .ok();
            if self.open.is_none() {
                self.status.send_replace(PreviewStatus::Unavailable);
            }
        }
    }

    async fn apply(&mut self, command: Command) {
        let changed = match command {
            Command::Enable => {
                if self.clear().await.is_ok() {
                    self.enable().await;
                }
                return;
            }
            Command::Clear(receipt) => {
                let result = self.clear().await;
                if let Some(tx) = receipt {
                    let _ = tx.send(result);
                }
                return;
            }
            Command::Forget(change) => {
                if let Some(open) = &mut self.open {
                    if !open.library.remove(&change) {
                        return;
                    }
                    self.save().await;
                } else if matches!(change, super::Change::Replaced(_)) {
                    return;
                }
                if self.open.is_none() && self.clear().await.is_ok() {
                    self.status.send_replace(PreviewStatus::Unavailable);
                }
                return;
            }
            Command::Load(access, session, kind, reply) => {
                let Some(open) = &mut self.open else {
                    return;
                };
                if reply.is_closed() {
                    return;
                }
                let (snapshot, changed) =
                    open.library.read(&access, &session, kind, library::now());
                let _ = reply.send(snapshot);
                changed
            }
            Command::Save(access, session, kind, snapshot, _permit) => {
                let Some(open) = &mut self.open else {
                    return;
                };
                open.library.save(
                    access,
                    session,
                    kind,
                    Arc::unwrap_or_clone(snapshot),
                    library::now(),
                );
                true
            }
        };
        if changed {
            self.flush
                .get_or_insert_with(|| Instant::now() + Duration::from_millis(350));
        }
    }

    async fn next(&mut self, rx: &mut mpsc::UnboundedReceiver<Command>) -> Option<Command> {
        loop {
            let Some(open) = &mut self.open else {
                return rx.recv().await;
            };
            let due = self
                .flush
                .unwrap_or_else(|| Instant::now() + Duration::from_secs(3600));
            if Instant::now() < due
                && let Ok(next) = timeout_at(due, rx.recv()).await
            {
                return next;
            }
            if self.flush.is_some() || open.library.trim(library::now()) {
                self.save().await;
            }
        }
    }
}

pub(super) async fn run(
    directory: Directory,
    enabled: bool,
    mut rx: mpsc::UnboundedReceiver<Command>,
    status: watch::Sender<PreviewStatus>,
) {
    let Ok(root) = directory.checked() else {
        status.send_replace(PreviewStatus::Unavailable);
        return;
    };
    let mut worker = Worker {
        store: Store::new(root),
        directory,
        status,
        open: None,
        flush: None,
    };
    if enabled {
        worker.enable().await;
    } else {
        let _ = worker.clear().await;
    }
    while let Some(command) = worker.next(&mut rx).await {
        worker.apply(command).await;
    }
    if worker.flush.is_some() {
        worker.save().await;
    }
}
