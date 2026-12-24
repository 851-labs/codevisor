use super::*;
use anyhow::{Context as _, ensure};
use serde::Serialize;
use std::{
    fs,
    io::{self, Write as _},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Session {
    pub key: String,
    current: Arc<AtomicBool>,
}

impl Session {
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            current: Arc::new(AtomicBool::new(true)),
        }
    }

    pub fn active(&self) -> bool {
        self.current.load(Ordering::Acquire)
    }

    pub fn close(&self) {
        self.current.store(false, Ordering::Release);
    }
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Owner {
    SignedOut,
    Session(String),
    Account(String),
}

pub(super) enum Outcome {
    Delivered,
    Rejected,
    Retry,
    Stop,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
struct Pending {
    id: String,
    owner: Owner,
    receipt: Receipt,
}

#[derive(Clone, Default, Deserialize, PartialEq, Serialize)]
struct Queue {
    pending: Vec<Pending>,
}

impl Queue {
    fn record(&mut self, owner: Owner, receipt: Receipt) {
        self.pending.retain(|entry| {
            entry.owner != owner
                || entry.receipt.plugin_id != receipt.plugin_id
                || entry.receipt.consent_key != receipt.consent_key
        });
        self.pending.push(Pending {
            id: Uuid::new_v4().to_string(),
            owner,
            receipt,
        });
    }

    fn adopt(&mut self, session: &Session, account: &str) -> Vec<Pending> {
        if !session.active() {
            return Vec::new();
        }
        let mut seen = std::collections::HashSet::new();
        let owner = Owner::Account(account.into());
        self.pending.reverse();
        self.pending.retain_mut(|entry| {
            if entry.owner == Owner::SignedOut
                || matches!(&entry.owner, Owner::Session(key) if key == &session.key)
            {
                entry.owner = owner.clone();
            }
            entry.owner != owner
                || seen.insert((
                    entry.receipt.plugin_id.clone(),
                    entry.receipt.consent_key.clone(),
                ))
        });
        self.pending.reverse();
        self.pending
            .iter()
            .filter(|entry| entry.owner == owner)
            .cloned()
            .collect()
    }
}

#[derive(Default)]
struct Store {
    file: PathBuf,
    active: AtomicBool,
    io: Mutex<()>,
    sending: tokio::sync::Mutex<()>,
}

#[derive(Clone)]
pub(super) struct Outbox(Arc<Store>);

impl Outbox {
    pub fn new(profile: &std::path::Path) -> Self {
        Self(Arc::new(Store {
            file: profile.join("plugin-consent-outbox.json"),
            active: AtomicBool::new(true),
            ..Store::default()
        }))
    }

    pub async fn record(&self, owner: Owner, receipt: Receipt) -> Result<()> {
        self.update(move |queue| queue.record(owner, receipt)).await
    }

    pub async fn flush<F, Fut>(&self, session: Session, account: String, send: F) -> Result<()>
    where
        F: Fn(Receipt) -> Fut,
        Fut: Future<Output = Outcome>,
    {
        let _sending = self.0.sending.lock().await;
        let owner = session.clone();
        let pending = self
            .update(move |queue| queue.adopt(&owner, &account))
            .await?;
        for entry in pending {
            if !self.active() || !session.active() {
                break;
            }
            match send(entry.receipt).await {
                Outcome::Stop => break,
                Outcome::Retry => continue,
                Outcome::Delivered | Outcome::Rejected => {
                    self.update(move |queue| queue.pending.retain(|item| item.id != entry.id))
                        .await?;
                }
            }
        }
        Ok(())
    }

    async fn update<T: Send + 'static>(
        &self,
        edit: impl FnOnce(&mut Queue) -> T + Send + 'static,
    ) -> Result<T> {
        let store = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = store.io.lock().unwrap();
            ensure!(store.active.load(Ordering::Acquire), "Inactive profile");
            let previous = store.load()?;
            let mut queue = previous.clone();
            let result = edit(&mut queue);
            if previous != queue {
                store.save(&queue)?;
            }
            Ok(result)
        })
        .await?
    }

    pub fn active(&self) -> bool {
        self.0.active.load(Ordering::Acquire)
    }

    pub fn deactivate(&self) {
        self.0.active.store(false, Ordering::Release);
    }

    pub fn reset(&mut self) -> impl Future<Output = Result<()>> + Send + 'static + use<> {
        self.deactivate();
        let previous = self.0.clone();
        self.0 = Arc::new(Store {
            file: previous.file.clone(),
            ..Store::default()
        });
        let next = self.0.clone();
        async move {
            tokio::task::spawn_blocking(move || {
                let _guard = previous.io.lock().unwrap();
                previous.remove()?;
                next.active.store(true, Ordering::Release);
                Ok(())
            })
            .await?
        }
    }
}

impl Store {
    fn directory(&self) -> Result<&std::path::Path> {
        let root = self.file.parent().context("Missing profile directory")?;
        ensure!(
            root.symlink_metadata()?.is_dir(),
            "Invalid profile directory"
        );
        Ok(root)
    }

    fn load(&self) -> Result<Queue> {
        self.directory()?;
        match self.file.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Queue::default()),
            Err(e) => return Err(e.into()),
            Ok(meta) => ensure!(meta.is_file(), "Invalid plugin consent outbox"),
        }
        Ok(serde_json::from_reader(io::BufReader::new(
            fs::File::open(&self.file)?,
        ))?)
    }

    fn save(&self, queue: &Queue) -> Result<()> {
        if queue.pending.is_empty() {
            return self.remove();
        }
        let mut staged = NamedTempFile::new_in(self.directory()?)?;
        staged.write_all(&serde_json::to_vec(queue)?)?;
        staged.as_file().sync_all()?;
        staged.persist(&self.file)?;
        Ok(())
    }

    fn remove(&self) -> Result<()> {
        self.directory()?;
        match fs::remove_file(&self.file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}
