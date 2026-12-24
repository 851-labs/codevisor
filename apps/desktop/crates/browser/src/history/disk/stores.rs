mod registry;

use self::registry::{Registry, check_profile, verified};
use super::{Command, read_bounded, validate, write_bytes};
use crate::history::{
    BrowserProfile,
    stores::{Operation, Owner},
};
use futures::channel::oneshot;
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};
use uuid::Uuid;

const MAX_RECORD_BYTES: u64 = 16 * 1024;
const GENERATION: &str = "website-data-reset";

#[derive(Serialize, Deserialize)]
struct Record {
    owner: Owner,
    generation: Option<Uuid>,
}

pub(super) fn preflight(directory: &Path) -> io::Result<()> {
    inspect(directory).map(drop)
}

pub(super) fn prepare_reset(directory: &Path) -> io::Result<()> {
    inspect(directory)?.preserve_unbound(directory)
}

fn inspect(directory: &Path) -> io::Result<Registry> {
    generation(directory)?;
    let mut registry = Registry::default();
    registry.collect(directory)?;
    Ok(registry)
}

struct Removal {
    key: String,
    reply: oneshot::Sender<io::Result<()>>,
}

pub(in crate::history) struct Request {
    operation: Operation,
    removals: async_channel::Sender<Removal>,
    done: oneshot::Sender<io::Result<()>>,
}

pub(in crate::history) struct Pending {
    removals: async_channel::Receiver<Removal>,
    done: oneshot::Receiver<io::Result<()>>,
}

pub(in crate::history) fn request(operation: Operation) -> (Command, Pending) {
    let (tx, rx) = async_channel::unbounded();
    let (done, finished) = oneshot::channel();
    let request = Request {
        operation,
        removals: tx,
        done,
    };
    (
        Command::Stores(request),
        Pending {
            removals: rx,
            done: finished,
        },
    )
}

impl Pending {
    pub(in crate::history) async fn finish(
        self,
        mut clear: impl AsyncFnMut(&str) -> io::Result<()>,
    ) -> io::Result<()> {
        while let Ok(removal) = self.removals.recv().await {
            let _ = removal.reply.send(clear(&removal.key).await);
        }
        self.done
            .await
            .map_err(|_| io::Error::other("Browser storage unavailable"))?
    }
}

impl Request {
    pub(super) async fn run(self, directory: &Path) {
        let status = match &self.operation {
            Operation::Open(profile) => self.register(directory, profile).await,
            Operation::Reset(active) => self.reset(directory, active).await,
        };
        let _ = self.done.send(status);
    }

    async fn clear(&self, key: &str) -> io::Result<()> {
        let (reply, cleared) = oneshot::channel();
        self.removals
            .try_send(Removal {
                key: key.to_owned(),
                reply,
            })
            .map_err(|_| io::Error::other("Browser reset cancelled"))?;
        cleared.await.map_err(io::Error::other)?
    }

    async fn register(&self, directory: &Path, profile: &BrowserProfile) -> io::Result<()> {
        check_profile(directory, profile)?;
        let generation = generation(directory)?;
        let path = directory.join(format!("{}.store", profile.key));
        let needs_clear = match verified(directory, &profile.key) {
            Ok(saved) if saved.generation == generation => return Ok(()),
            Ok(_) => true,
            Err(error) if error.kind() == io::ErrorKind::NotFound => generation.is_some(),
            Err(error) => return Err(error),
        };
        let record = Record {
            owner: profile.owner.clone(),
            generation,
        };
        let bytes = serde_json::to_vec(&record)?;
        if bytes.len() as u64 > MAX_RECORD_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Oversized browser store identity",
            ));
        }
        if needs_clear {
            self.clear(&profile.key).await?;
        }
        write_bytes(&path, &bytes)
    }

    async fn reset(&self, directory: &Path, active: &[BrowserProfile]) -> io::Result<()> {
        let mut registry = Registry::default();
        let mut result = registry
            .collect(directory)
            .and_then(|()| registry.check_bound());
        result = result.and(advance_generation(directory));
        let mut keys = registry.registered.clone();
        for profile in active {
            match check_profile(directory, profile) {
                Ok(()) => {
                    keys.insert(profile.key.clone());
                }
                Err(error) => result = result.and(Err(error)),
            }
        }
        for key in keys {
            let registered = registry.registered.contains(&key);
            result = result.and(self.remove(directory, &key, registered).await);
        }
        result
    }

    async fn remove(&self, directory: &Path, key: &str, registered: bool) -> io::Result<()> {
        validate(directory)?;
        let has_record = match verified(directory, key) {
            Ok(_) => true,
            Err(error) if !registered && error.kind() == io::ErrorKind::NotFound => false,
            Err(error) => return Err(error),
        };
        self.clear(key).await?;
        if has_record {
            verified(directory, key)?;
            fs::remove_file(directory.join(format!("{key}.store")))?;
        }
        Ok(())
    }
}

fn generation(directory: &Path) -> io::Result<Option<Uuid>> {
    match read_bounded(&directory.join(GENERATION), 16) {
        Ok(bytes) => Uuid::from_slice(&bytes)
            .map(Some)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn advance_generation(directory: &Path) -> io::Result<()> {
    generation(directory)?;
    write_bytes(&directory.join(GENERATION), Uuid::new_v4().as_bytes())
}
