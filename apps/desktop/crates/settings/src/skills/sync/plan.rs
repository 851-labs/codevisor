use super::super::Skills;
use anyhow::{Context as _, Result, ensure};
use desktop_core::download_name::is_portable_component;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
pub(super) struct Document {
    namespace: String,
    entries: Vec<Entry>,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct Entry {
    key: String,
    value: Option<Published>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deleted: bool,
    timestamp: Stamp,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Published {
    hash: String,
    name: String,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stamp {
    wall_ms: u64,
    counter: u64,
    device_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Missing {
    pub directory_name: String,
    pub hash: String,
}

pub(super) type Entries = BTreeMap<String, Entry>;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Catalog {
    entries: Entries,
    installed: BTreeMap<String, Installed>,
}

#[derive(Clone, PartialEq, Eq)]
struct Installed {
    name: String,
    description: String,
    invalid: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Plan {
    sides: [Catalog; 2],
    pub merged: Entries,
}

fn safe_directory(key: &str) -> bool {
    is_portable_component(key) && key.trim() == key && !key.starts_with('.')
}

impl Entry {
    fn validate(&self) -> Result<()> {
        const MAX_SAFE: u64 = (1 << 53) - 1;
        let device = &self.timestamp.device_id;
        ensure!(
            safe_directory(&self.key)
                && self.timestamp.wall_ms < MAX_SAFE
                && self.timestamp.counter < MAX_SAFE
                && !device.is_empty()
                && device.len() <= 512
                && device.bytes().all(|b| b.is_ascii_graphic()),
            "Invalid skill revision"
        );
        ensure!(
            self.deleted == self.value.is_none(),
            "Invalid skill removal"
        );
        if let Some(item) = &self.value {
            ensure!(
                item.hash.len() == 64
                    && item
                        .hash
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
                "Invalid skill hash"
            );
        }
        Ok(())
    }

    fn hash(&self) -> Option<&str> {
        self.value.as_ref().map(|p| p.hash.as_str())
    }
}

impl Document {
    pub fn revision(mut self, key: &str) -> Result<Option<Entry>> {
        self.entries.retain(|entry| entry.key == key);
        Ok(self.validated()?.remove(key))
    }

    pub fn validated(self) -> Result<Entries> {
        ensure!(
            self.namespace == "codevisor-skills",
            "Unexpected skill namespace"
        );
        let mut entries = Entries::new();
        for entry in self.entries {
            entry.validate()?;
            ensure!(
                entries.insert(entry.key.clone(), entry).is_none(),
                "Duplicate skill"
            );
        }
        Ok(entries)
    }
}

impl Catalog {
    pub fn new(doc: Document, skills: Skills) -> Result<Self> {
        let entries = doc.validated()?;
        let mut installed = BTreeMap::new();
        for s in skills.skills {
            ensure!(safe_directory(&s.directory_name), "Invalid skill folder");
            let skill = Installed {
                name: s.name,
                description: s.description,
                invalid: s.invalid,
            };
            ensure!(
                installed.insert(s.directory_name, skill).is_none(),
                "Duplicate folder"
            );
        }
        Ok(Self { entries, installed })
    }

    fn offers(&self, key: &str, hash: &str) -> bool {
        self.entries.get(key).is_some_and(|e| {
            e.hash() == Some(hash)
                && self.installed.get(key).is_some_and(|s| {
                    !s.invalid && e.value.as_ref().is_some_and(|v| v.name == s.name)
                })
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Change {
    Install,
    Update,
    Repair,
    Remove,
    Publish,
}

impl Plan {
    pub fn new(sides: [Catalog; 2]) -> Result<Self> {
        let mut merged = Entries::new();
        let mut seen = BTreeMap::new();
        for side in &sides {
            for key in side.entries.keys().chain(side.installed.keys()) {
                ensure!(
                    seen.insert(key.to_lowercase(), key)
                        .is_none_or(|old| old == key),
                    "Ambiguous skill folder"
                );
            }
            for (key, e) in &side.entries {
                if let Some(old) = merged.get(key) {
                    ensure!(
                        e.timestamp != old.timestamp || e == old,
                        "Conflicting skill revision"
                    );
                    if old.timestamp >= e.timestamp {
                        continue;
                    }
                }
                merged.insert(key.clone(), e.clone());
            }
        }
        Ok(Self { sides, merged })
    }

    pub fn delta(&self, side: usize) -> Vec<&Entry> {
        self.merged
            .values()
            .filter(|e| self.sides[side].entries.get(&e.key) != Some(e))
            .collect()
    }

    pub fn changes(&self, side: usize) -> BTreeMap<&str, Change> {
        let current = &self.sides[side];
        let mut changes = BTreeMap::new();
        for key in current.installed.keys() {
            if !current.entries.contains_key(key) {
                changes.insert(key.as_str(), Change::Publish);
            }
        }
        for (key, e) in &self.merged {
            let installed = current.installed.contains_key(key);
            let old = current.entries.get(key);
            let change = match (installed, e.deleted) {
                (true, true) => Change::Remove,
                (false, true) => continue,
                (false, false) if old == Some(e) => Change::Repair,
                (false, false) => Change::Install,
                (true, false) if old.is_none() => Change::Publish,
                (true, false) if old.and_then(Entry::hash) != e.hash() => Change::Update,
                (true, false) => continue,
            };
            changes.insert(key, change);
        }
        changes
    }

    pub fn transfers(&self, side: usize, requests: &[Missing]) -> Result<BTreeSet<String>> {
        let mut hashes = BTreeSet::new();
        let donor = &self.sides[1 - side];
        for r in requests {
            let entry = self
                .merged
                .get(&r.directory_name)
                .context("Unknown skill")?;
            ensure!(
                entry.hash() == Some(&r.hash) && donor.offers(&r.directory_name, &r.hash),
                "No verified copy of this skill"
            );
            hashes.insert(r.hash.clone());
        }
        Ok(hashes)
    }

    pub fn needs_publication(&self) -> bool {
        self.sides
            .iter()
            .any(|c| c.installed.keys().any(|k| !c.entries.contains_key(k)))
    }

    pub fn shareable(&self) -> bool {
        self.merged.iter().all(|(key, entry)| {
            entry.hash().is_none_or(|hash| {
                self.sides.iter().all(|c| c.entries.get(key) == Some(entry))
                    || self.sides.iter().any(|c| c.offers(key, hash))
            })
        })
    }

    pub fn agrees(&self, observed: &[Catalog; 2]) -> bool {
        observed.iter().all(|c| c.entries == self.merged)
    }

    pub fn settled(&self, observed: &[Catalog; 2]) -> bool {
        observed.iter().all(|current| {
            current.entries == self.merged
                && current.installed.keys().eq(self
                    .merged
                    .values()
                    .filter(|e| !e.deleted)
                    .map(|e| &e.key))
                && current.installed.keys().all(|key| {
                    self.merged[key]
                        .hash()
                        .is_some_and(|hash| current.offers(key, hash))
                })
        })
    }
}
