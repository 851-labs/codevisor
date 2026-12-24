use super::{Command, read_bounded, validate, write_bytes};
use crate::history::{
    BrowserProfile,
    stores::{Operation, Owner},
};
use futures::channel::oneshot;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, fs, io, path::Path};
use uuid::Uuid;

const MAX_RECORD_BYTES: u64 = 16 * 1024;
const GENERATION: &str = "website-data-reset";

#[derive(Serialize, Deserialize)]
struct Record {
    owner: Owner,
    generation: Option<Uuid>,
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
            Operation::Reset(keys) => self.reset(directory, keys.clone()).await,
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
        let generation = generation(directory)?;
        let path = directory.join(format!("{}.store", profile.key));
        match verified(&path, &profile.key) {
            Ok(saved) if saved.generation == generation => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound && generation.is_none() => {}
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => self.clear(&profile.key).await?,
        }
        let record = Record {
            owner: profile.owner.clone(),
            generation,
        };
        let bytes = serde_json::to_vec(&record)?;
        if bytes.len() as u64 > MAX_RECORD_BYTES {
            return Err(io::Error::other("Oversized browser store identity"));
        }
        write_bytes(&path, &bytes)
    }

    async fn reset(&self, directory: &Path, mut keys: BTreeSet<String>) -> io::Result<()> {
        let mut registered = BTreeSet::new();
        let mut result = collect(directory, &mut registered);
        result = result.and(advance_generation(directory));
        keys.extend(registered.iter().cloned());
        for key in keys {
            let status = self.clear(&key).await.and_then(|()| {
                if registered.contains(&key) {
                    let path = directory.join(format!("{key}.store"));
                    verified(&path, &key)?;
                    fs::remove_file(path)?;
                }
                Ok(())
            });
            result = result.and(status);
        }
        result
    }
}

fn generation(directory: &Path) -> io::Result<Option<Uuid>> {
    match read_bounded(&directory.join(GENERATION), 16) {
        Ok(bytes) => Uuid::from_slice(&bytes).map(Some).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn advance_generation(directory: &Path) -> io::Result<()> {
    generation(directory)?;
    write_bytes(&directory.join(GENERATION), Uuid::new_v4().as_bytes())
}

fn collect(directory: &Path, keys: &mut BTreeSet<String>) -> io::Result<()> {
    if !directory.try_exists()? {
        return Ok(());
    }
    validate(directory)?;
    let mut result = Ok(());
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(key) = name.to_str().and_then(|s| s.strip_suffix(".store")) else {
            continue;
        };
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        match verified(&entry.path(), key) {
            Ok(_) => {
                keys.insert(key.to_owned());
            }
            Err(error) => result = Err(error),
        }
    }
    result
}

fn verified(path: &Path, key: &str) -> io::Result<Record> {
    let bytes = read_bounded(path, MAX_RECORD_BYTES)?;
    let record: Record = serde_json::from_slice(&bytes)?;
    let root = path
        .ancestors()
        .nth(2)
        .ok_or_else(|| io::Error::other("Missing browser profile directory"))?;
    if BrowserProfile::scoped(Some(root.into()), record.owner.clone()).key != key {
        return Err(io::Error::other("Invalid browser store identity"));
    }
    Ok(record)
}
