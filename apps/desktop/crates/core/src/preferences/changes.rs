use super::{
    Entry, Kind, Preferences, Timestamp,
    values::{merge_members, merge_order},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error};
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

impl Serialize for Changes {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.collect_map(
            self.edits
                .iter()
                .map(|(key, edit)| (key, (&edit.before, &edit.after))),
        )
    }
}

impl<'de> Deserialize<'de> for Changes {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        let saved = BTreeMap::<String, (Option<Value>, Option<Value>)>::deserialize(deserializer)?;
        let mut edits = Self::default();
        for (key, (before, after)) in saved {
            edits
                .record(&key, before, after)
                .map_err(D::Error::custom)?;
        }
        Ok(edits)
    }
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

    pub fn reconcile(&mut self, queued: &mut Self, current: &Preferences) -> bool {
        let count = self.edits.len();
        self.edits.retain(|key, attempt| {
            if current.is_unsupported(key) {
                return true;
            }
            let stored = current.get(key);
            if stored == attempt.after.as_ref() && (stored.is_some() || current.is_deleted(key)) {
                return false;
            }
            let Some(next) = queued.edits.get_mut(key) else {
                return true;
            };
            if attempt.after != next.before || attempt.before.as_ref() != stored {
                return true;
            }
            next.before = attempt.before.take();
            if next.before == next.after {
                queued.edits.remove(key);
            }
            false
        });
        count != self.edits.len()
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

#[cfg(test)]
mod tests {
    use super::{Changes, Preferences};
    use serde_json::{Value, json};
    use uuid::Uuid;
    const PINS: &str = "sidebar.pinnedWorkspaces";
    const GROUP: &str = "sidebar.grouping";
    const DEVICE: Uuid = Uuid::from_u128(123);

    fn server(group: &str, pins: Value) -> Preferences {
        let timestamp = json!({"wallMs":100,"counter":1,"deviceId":"other"});
        serde_json::from_value(json!({"namespace":"client-preferences","entries":[
            {"key":GROUP,"value":group,"timestamp":timestamp},
            {"key":PINS,"value":pins,"timestamp":timestamp}
        ]}))
        .unwrap()
    }

    fn restored() -> Changes {
        let mut edits = Changes::default();
        edits
            .record(GROUP, Some(json!("machine")), Some(json!("project")))
            .unwrap();
        edits
            .record(PINS, Some(json!(["first"])), Some(json!(["second"])))
            .unwrap();
        serde_json::from_slice(&serde_json::to_vec(&edits).unwrap()).unwrap()
    }

    #[test]
    fn interrupted_edits_rebase_pins_and_preserve_a_newer_grouping() {
        let current = server("flat", json!(["first", "remote"]));
        let request = restored().prepare(&current, &current, DEVICE, 500).unwrap();
        assert_eq!(request.entries.len(), 1);
        assert_eq!(request.entries[0].key, PINS);
        assert_eq!(request.entries[0].value, json!(["remote", "second"]));
    }

    #[test]
    fn a_lost_response_does_not_republish_confirmed_edits() {
        let current = server("project", json!(["remote", "second"]));
        let request = restored().prepare(&current, &current, DEVICE, 500).unwrap();
        assert!(request.entries.is_empty());
    }

    #[test]
    fn recovery_can_skip_a_superseded_write_or_publish_an_undo_of_a_confirmed_write() {
        for (group, count) in [("machine", 0), ("project", 1)] {
            let current = server(group, json!(["second"]));
            let mut sending = restored();
            let mut queued = Changes::default();
            queued
                .record(GROUP, Some(json!("project")), Some(json!("machine")))
                .unwrap();
            assert!(sending.reconcile(&mut queued, &current));
            assert!(sending.is_empty());
            let request = queued.prepare(&current, &current, DEVICE, 500).unwrap();
            assert_eq!(request.entries.len(), count);
            if let Some(entry) = request.entries.first() {
                assert_eq!(entry.value, "machine");
            }
        }
    }

    #[test]
    fn interrupted_writes_to_multiple_keys_reconcile_independently() {
        let mut sending = restored();
        let current = server("machine", json!(["remote", "second"]));
        let mut queued = Changes::default();
        queued
            .record(GROUP, Some(json!("project")), Some(json!("flat")))
            .unwrap();
        assert!(sending.reconcile(&mut queued, &current));
        assert!(sending.pending(PINS));
        assert!(!sending.pending(GROUP));
        let request = queued.prepare(&current, &current, DEVICE, 500).unwrap();
        assert_eq!(request.entries.len(), 1);
        assert_eq!(request.entries[0].value, "flat");
    }

    #[test]
    fn persisted_edits_cannot_extend_the_supported_keys_or_bypass_size_and_type_checks() {
        for invalid in [
            json!({"server.secrets":[null,"unsupported"]}),
            json!({GROUP:["machine","future"]}),
            json!({GROUP:["project"]}),
            json!({PINS:["bad",[]]}),
            json!({PINS:[[],["a".repeat(4097)]]}),
            json!({"composer.favoriteModels":[[],[{"harnessID":"h","modelValue":"m","other":1}]]}),
        ] {
            assert!(serde_json::from_value::<Changes>(invalid).is_err());
        }
    }
}
