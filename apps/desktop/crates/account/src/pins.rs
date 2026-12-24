use crate::{
    error::{Problem, Result},
    links::Origin,
    roster::{Machine, Roster, Sandbox},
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
type Registrations = BTreeMap<String, Registration>;

#[derive(Clone)]
struct Registration {
    key: String,
    ephemeral: Option<Sandbox>,
}

pub(crate) struct Pins {
    store: Store,
    registered: Registrations,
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
    ephemeral: Option<Sandbox>,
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
        if !self
            .registered
            .get(machine.id())
            .is_some_and(|entry| entry.key == key && entry.ephemeral == machine.ephemeral)
        {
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
            ephemeral: machine.ephemeral.clone(),
        })
    }

    pub async fn confirm(&self, review: Review) -> Result<Arc<Self>> {
        if !self.registered.get(&review.id).is_some_and(|entry| {
            entry.key == review.presented && entry.ephemeral == review.ephemeral
        }) || self.saved.get(&review.id) != Some(&review.previous)
        {
            return Err(CHANGED);
        }
        self.store
            .clone()
            .update(self.registered.clone(), Update::Confirm(review))
            .await
    }
}

fn registrations(roster: &Roster) -> Registrations {
    roster
        .registrations()
        .map(|m| {
            (
                m.id().to_owned(),
                Registration {
                    key: m.target.public_key().to_owned(),
                    ephemeral: m.ephemeral.clone(),
                },
            )
        })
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
    desktop_core::profile_path::configured().map_err(|_| UNAVAILABLE)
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
        self.update(registrations(roster), Update::Reconcile(previous))
            .await
    }

    async fn update(self, registered: Registrations, update: Update) -> Result<Arc<Pins>> {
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

    fn persist(&self, registered: &Registrations, update: Update) -> anyhow::Result<Keys> {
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

fn apply(saved: &mut Keys, registered: &Registrations, update: Update) -> Result<bool> {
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
            let before = saved.len();
            if let Some(previous) = previous {
                pin_missing(saved, &previous.saved);
            }
            pin_missing(saved, registered.iter().map(|(id, entry)| (id, &entry.key)));
            Ok(saved.len() != before)
        }
    }
}

fn pin_missing<'a>(
    saved: &mut Keys,
    candidates: impl IntoIterator<Item = (&'a String, &'a String)>,
) {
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
