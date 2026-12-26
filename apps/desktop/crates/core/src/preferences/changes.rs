use super::{
    Entry, Kind, Preferences, Timestamp,
    values::{merge_members, merge_order},
};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Default)]
pub struct Changes {
    edits: BTreeMap<String, Edit>,
}

#[derive(Clone)]
struct Edit {
    kind: Kind,
    before: Option<Value>,
    after: Option<Value>,
}

#[derive(Serialize)]
pub(super) struct Request {
    pub(super) entries: Vec<Entry>,
}

impl Changes {
    pub fn record(&mut self, key: &str, before: Option<Value>, after: Option<Value>) -> Result<()> {
        let kind = Kind::of(key).context("This preference is local only")?;
        if before == after {
            return Ok(());
        }
        ensure!(
            before.iter().chain(&after).all(|value| kind.accepts(value)),
            "Unsupported client preference value"
        );

        let before = match self.edits.remove(key) {
            Some(pending) if pending.after == before => pending.before,
            _ => before,
        };
        if before != after {
            self.edits.insert(
                key.into(),
                Edit {
                    kind,
                    before,
                    after,
                },
            );
        }
        Ok(())
    }

    pub fn append(&mut self, newer: Self) {
        for (key, mut edit) in newer.edits {
            if let Some(previous) = self.edits.remove(&key)
                && previous.after == edit.before
            {
                edit.before = previous.before;
            }
            if edit.before != edit.after {
                self.edits.insert(key, edit);
            }
        }
    }

    pub fn pending(&self, key: &str) -> bool {
        self.edits.contains_key(key)
    }

    pub fn is_empty(&self) -> bool {
        self.edits.is_empty()
    }

    pub(super) fn prepare(
        &self,
        known: &Preferences,
        current: &Preferences,
        device: Uuid,
        now_ms: i64,
    ) -> Result<Request> {
        let mut entries: Vec<Entry> = Vec::new();
        for (key, edit) in &self.edits {
            if known.is_unsupported(key) || current.is_unsupported(key) {
                continue;
            }
            let stored = current.get(key);
            if stored == edit.after.as_ref() {
                continue;
            }
            let value = edit.rebase(key, known, current);
            if value.as_ref() == stored {
                continue;
            }
            ensure!(
                value.as_ref().is_none_or(|value| edit.kind.accepts(value)),
                "Merged client preference exceeds the size limit"
            );
            let last = entries
                .last()
                .map(|entry| &entry.timestamp)
                .or(current.latest.as_ref());
            entries.push(Entry {
                key: key.clone(),
                deleted: value.is_none(),
                value: value.unwrap_or_default(),
                timestamp: Timestamp::next(last, now_ms, device)?,
            });
        }
        Ok(Request { entries })
    }
}

impl Edit {
    fn rebase(&self, key: &str, known: &Preferences, current: &Preferences) -> Option<Value> {
        let stored = current.get(key);
        if matches!(self.kind, Kind::Grouping | Kind::Flag) {
            let stale = match stored {
                Some(value) => Some(value) != self.before.as_ref(),
                None => {
                    current.is_deleted(key) && (!known.is_deleted(key) || self.before.is_some())
                }
            };
            if stale {
                return stored.cloned();
            }
            return self.after.clone();
        }

        let before = if stored.is_none()
            && !current.is_deleted(key)
            && known.get(key).is_none()
            && !known.is_deleted(key)
        {
            &[]
        } else {
            as_list(self.before.as_ref())
        };
        let after = as_list(self.after.as_ref());
        let merged = if self.kind == Kind::Order && !after.is_empty() {
            merge_order(as_list(stored), before, after)
        } else {
            merge_members(as_list(stored), before, after)
        };
        if merged.is_empty() && (self.after.is_none() || stored.is_none()) {
            return None;
        }
        Some(Value::Array(merged))
    }
}

fn as_list(value: Option<&Value>) -> &[Value] {
    value.and_then(Value::as_array).map_or(&[], Vec::as_slice)
}
