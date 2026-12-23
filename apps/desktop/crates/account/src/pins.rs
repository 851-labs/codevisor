use crate::{
    error::{Problem, Result},
    links::Origin,
    roster::{Machine, Roster},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, btree_map::Entry},
    fs,
    io::ErrorKind,
    path::PathBuf,
    sync::Arc,
};
use tempfile::NamedTempFile;

const UNAVAILABLE: Problem = Problem::Message(
    "Couldn’t read or save trusted machine keys. Check access to your desktop profile and try again.",
);
const CHANGED: Problem =
    Problem::Message("The machine key changed again. Review it before trusting it.");

type Keys = BTreeMap<String, String>;

pub(crate) struct Pins {
    store: Store,
    registered: Keys,
    saved: Keys,
}

enum Update {
    Reconcile(Option<Arc<Pins>>),
    Confirm(Review),
}

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct Review {
    pub id: String,
    pub name: String,
    pub previous: String,
    pub presented: String,
}

pub(crate) enum Trust<'a> {
    Checking,
    Invalid,
    Changed(&'a str),
    Verified(&'a str),
}

impl Pins {
    pub async fn reconcile(
        origin: &Origin,
        user: &str,
        roster: &Roster,
        previous: Option<Arc<Self>>,
    ) -> Result<Arc<Self>> {
        Store::new(profile_folder()?, origin, user)
            .reconcile(roster, previous)
            .await
    }

    pub fn trust(&self, machine: &Machine) -> Trust<'_> {
        let key = machine.target.public_key();
        if self.registered.get(machine.id()).map(String::as_str) != Some(key) {
            return Trust::Checking;
        }
        if !valid_key(key) {
            return Trust::Invalid;
        }
        match self.saved.get(machine.id()) {
            Some(pin) if key == pin => Trust::Verified(pin),
            Some(pin) => Trust::Changed(pin),
            None => Trust::Checking,
        }
    }

    pub fn review(&self, machine: &Machine) -> Option<Review> {
        let Trust::Changed(previous) = self.trust(machine) else {
            return None;
        };
        Some(Review {
            id: machine.id().to_owned(),
            name: machine.name.clone(),
            previous: previous.to_owned(),
            presented: machine.target.public_key().to_owned(),
        })
    }

    pub async fn confirm(&self, review: Review) -> Result<Arc<Self>> {
        if self.registered.get(&review.id) != Some(&review.presented)
            || self.saved.get(&review.id) != Some(&review.previous)
        {
            return Err(CHANGED);
        }
        self.store
            .clone()
            .update(self.registered.clone(), Update::Confirm(review))
            .await
    }
}

fn registered_keys(roster: &Roster) -> Keys {
    roster
        .registrations()
        .map(|m| (m.id().to_owned(), m.target.public_key().to_owned()))
        .collect()
}

fn valid_key(key: &str) -> bool {
    let mut bytes = [0u8; 32];
    URL_SAFE_NO_PAD.decode_slice(key, &mut bytes) == Ok(bytes.len())
}

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct Store {
    folder: PathBuf,
    origin: String,
    user: String,
}

#[derive(Default, Deserialize, Serialize)]
struct FileContents {
    origins: BTreeMap<String, BTreeMap<String, Keys>>,
}

fn profile_folder() -> Result<PathBuf> {
    match std::env::var_os("CODEVISOR_DESKTOP_DATA") {
        Some(path) if path.is_empty() => Err(UNAVAILABLE),
        Some(path) => Ok(PathBuf::from(path)),
        None => dirs::data_local_dir()
            .map(|path| path.join("Codevisor Rust Alpha"))
            .ok_or(UNAVAILABLE),
    }
}

impl Store {
    pub fn new(folder: PathBuf, origin: &Origin, user: &str) -> Self {
        Self {
            folder,
            origin: origin.as_str().to_owned(),
            user: user.to_owned(),
        }
    }

    pub async fn reconcile(
        self,
        roster: &Roster,
        previous: Option<Arc<Pins>>,
    ) -> Result<Arc<Pins>> {
        let previous = previous.filter(|pins| pins.store == self);
        self.update(registered_keys(roster), Update::Reconcile(previous))
            .await
    }

    async fn update(self, registered: Keys, update: Update) -> Result<Arc<Pins>> {
        tokio::task::spawn_blocking(move || {
            let saved = self
                .persist(&registered, update)
                .map_err(|error| error.downcast::<Problem>().unwrap_or(UNAVAILABLE))?;
            Ok(Arc::new(Pins {
                store: self,
                registered,
                saved,
            }))
        })
        .await
        .map_err(|_| UNAVAILABLE)?
    }

    fn persist(&self, registered: &Keys, update: Update) -> anyhow::Result<Keys> {
        let file = crate::pin_file::PinFile::lock(&self.folder)?;
        let path = file.path;
        let mut contents: FileContents = match fs::read(&path) {
            Ok(data) => serde_json::from_slice(&data)?,
            Err(e) if e.kind() == ErrorKind::NotFound => FileContents::default(),
            Err(e) => return Err(e.into()),
        };
        let saved = contents
            .origins
            .entry(self.origin.clone())
            .or_default()
            .entry(self.user.clone())
            .or_default();
        let dirty = apply(saved, registered, update)?;
        let result = saved.clone();
        if dirty {
            let mut staged = NamedTempFile::new_in(&self.folder)?;
            serde_json::to_writer(&mut staged, &contents)?;
            staged.as_file().sync_all()?;
            staged.persist(path)?;
        }
        Ok(result)
    }
}

fn apply(saved: &mut Keys, registered: &Keys, update: Update) -> Result<bool> {
    if !saved.values().all(|key| valid_key(key)) {
        return Err(UNAVAILABLE);
    }
    match update {
        Update::Confirm(review) => {
            if saved.get(&review.id) != Some(&review.previous) || !valid_key(&review.presented) {
                return Err(CHANGED);
            }
            saved.insert(review.id, review.presented);
            Ok(true)
        }
        Update::Reconcile(previous) => {
            // Another window may have confirmed a change since the last refresh.
            // Prefer its durable pin. Restore missing pins from this session first.
            let before = saved.len();
            if let Some(previous) = previous {
                pin_missing(saved, &previous.saved);
            }
            pin_missing(saved, registered);
            Ok(saved.len() != before)
        }
    }
}

fn pin_missing(saved: &mut Keys, candidates: &Keys) {
    for (id, key) in candidates {
        if let Entry::Vacant(slot) = saved.entry(id.clone())
            && valid_key(key)
        {
            slot.insert(key.clone());
        }
    }
}

#[cfg(test)]
mod tests;
