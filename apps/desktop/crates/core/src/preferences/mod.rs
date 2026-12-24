mod screen;
pub use screen::clear_screen_preferences;
mod changes;
mod transport;
mod values;

pub use changes::Changes;
pub use transport::PreferenceSync;

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};
use uuid::Uuid;
use values::Kind;

pub const NAMESPACE: &str = "client-preferences";

#[derive(Clone, Default, Deserialize)]
#[serde(try_from = "Document")]
pub struct Preferences {
    entries: BTreeMap<String, Arc<Record>>,
    latest: Option<Timestamp>,
}

impl Preferences {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match &self.entries.get(key)?.state {
            State::Present(value) => Some(value),
            _ => None,
        }
    }

    pub fn is_deleted(&self, key: &str) -> bool {
        self.entries
            .get(key)
            .is_some_and(|entry| entry.state == State::Deleted)
    }

    pub fn is_unsupported(&self, key: &str) -> bool {
        self.entries
            .get(key)
            .is_some_and(|entry| entry.state == State::Unsupported)
    }

    pub fn merge(&mut self, incoming: Self) -> bool {
        self.latest = self.latest.take().max(incoming.latest);
        let mut changed = false;
        for (key, record) in incoming.entries {
            changed |= self.adopt(key, record);
        }
        changed
    }

    fn adopt(&mut self, key: String, record: Arc<Record>) -> bool {
        let previous = self.entries.get(&key);
        if previous.is_some_and(|old| old.timestamp >= record.timestamp) {
            return false;
        }
        let changed = previous.is_none_or(|old| old.state != record.state);
        self.entries.insert(key, record);
        changed
    }
}

struct Record {
    timestamp: Timestamp,
    state: State,
}

#[derive(PartialEq)]
enum State {
    Present(Value),
    Deleted,
    Unsupported,
}

#[derive(Deserialize)]
struct Document {
    namespace: String,
    entries: Vec<Entry>,
}

#[derive(Deserialize, Serialize)]
struct Entry {
    key: String,
    value: Value,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deleted: bool,
    timestamp: Timestamp,
}

impl TryFrom<Document> for Preferences {
    type Error = anyhow::Error;

    fn try_from(document: Document) -> Result<Self> {
        ensure!(
            document.namespace == NAMESPACE,
            "Unexpected preference namespace"
        );
        let mut preferences = Self::default();
        for entry in document.entries {
            let timestamp = entry.timestamp;
            timestamp.validate()?;
            if preferences
                .latest
                .as_ref()
                .is_none_or(|last| last < &timestamp)
            {
                preferences.latest = Some(timestamp.clone());
            }
            let Some(kind) = Kind::of(&entry.key) else {
                continue;
            };
            let state = if entry.deleted {
                State::Deleted
            } else if kind.accepts(&entry.value) {
                State::Present(entry.value)
            } else {
                State::Unsupported
            };
            preferences.adopt(entry.key, Arc::new(Record { timestamp, state }));
        }
        Ok(preferences)
    }
}

const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;
const MAX_DEVICE_BYTES: usize = 256;

#[derive(Clone, Eq, PartialEq, Ord, PartialOrd, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Timestamp {
    wall_ms: i64,
    counter: i64,
    device_id: String,
}

impl Timestamp {
    fn validate(&self) -> Result<()> {
        ensure!(
            (0..=MAX_SAFE_INTEGER).contains(&self.wall_ms)
                && (0..=MAX_SAFE_INTEGER).contains(&self.counter)
                && (1..=MAX_DEVICE_BYTES).contains(&self.device_id.len()),
            "Invalid client preference timestamp"
        );
        Ok(())
    }

    fn next(last: Option<&Self>, now_ms: i64, device: Uuid) -> Result<Self> {
        let (wall_ms, counter) = match last {
            Some(last) if now_ms <= last.wall_ms => (last.wall_ms, last.counter + 1),
            _ => (now_ms, 0),
        };
        let stamp = Self {
            wall_ms,
            counter,
            device_id: device.to_string(),
        };
        stamp.validate()?;
        Ok(stamp)
    }
}

#[cfg(test)]
mod tests;
