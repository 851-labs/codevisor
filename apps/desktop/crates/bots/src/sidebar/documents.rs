use crate::sections::{Changes, Sections};
use anyhow::{Result, ensure};
use desktop_core::Client;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const PATH: &str = "/v1/sync/bot-sections";

#[derive(Clone, Default, Deserialize)]
pub(super) struct Document {
    namespace: String,
    entries: Vec<Entry>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Entry {
    key: String,
    value: Value,
    #[serde(default)]
    deleted: bool,
    timestamp: Timestamp,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
struct Timestamp {
    wall_ms: i64,
    counter: u64,
    device_id: String,
}

impl Document {
    pub async fn load(client: &Client) -> Result<Self> {
        Self::validate(client.get(PATH).await?)
    }

    pub async fn save(client: &Client, changes: Changes) -> Result<Self> {
        Self::validate(client.put(PATH, &changes).await?)
    }

    fn validate(document: Self) -> Result<Self> {
        ensure!(
            document.namespace == "bot-sections",
            "Unexpected bot section data."
        );
        Ok(document)
    }

    pub fn merge<'a>(documents: impl Iterator<Item = &'a Self>) -> Result<Sections> {
        let mut latest = BTreeMap::<String, &Entry>::new();
        for entry in documents.flat_map(|doc| &doc.entries) {
            let Some((kind @ ("section" | "member"), id)) = entry.key.split_once(':') else {
                continue;
            };
            let key = format!("{kind}:{}", id.to_ascii_lowercase());
            let current = latest.entry(key).or_insert(entry);
            if entry.timestamp > current.timestamp {
                *current = entry;
            }
        }
        let entries: Vec<_> = latest.into_values().collect();
        Ok(serde_json::from_value(json!({ "entries": entries }))?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn a_remote_membership_uses_the_latest_section_even_when_an_older_replica_arrives_last() {
        let id = Uuid::from_u128(42);
        let section = format!("section:{id}");
        let entry = |key: &str, value: Value, clock: u64| {
            json!({
                "key":key, "deleted":value.is_null(), "value":value,
                "timestamp":{"wallMs":9, "counter":clock, "deviceId":"device"}
            })
        };
        let document = |entries: Vec<Value>| -> Document {
            serde_json::from_value(json!({"namespace":"bot-sections", "entries":entries})).unwrap()
        };
        let name = |name: &str| json!({"name": name, "position":"0000000000001"});
        let first = document(vec![
            entry(&section, name("Old"), 1),
            entry("member:bot", json!({"section":id}), 2),
        ]);
        let renamed = document(vec![entry(&section, name("Work"), 3)]);
        let deleted = document(vec![entry(&section, Value::Null, 4)]);
        let merged = Document::merge([&renamed, &first].into_iter()).unwrap();
        assert_eq!(merged.get(id).unwrap().name, "Work");
        assert_eq!(merged.membership("bot"), Some(id));
        let ungrouped = document(vec![entry("member:BOT", Value::Null, 5)]);
        let merged = Document::merge([&ungrouped, &first].into_iter()).unwrap();
        assert!(merged.get(id).is_some());
        assert_eq!(merged.membership("bot"), None);
        let merged = Document::merge([&deleted, &first, &renamed].into_iter()).unwrap();
        assert!(merged.items.is_empty());
        assert_eq!(merged.membership("bot"), None);
    }
}
