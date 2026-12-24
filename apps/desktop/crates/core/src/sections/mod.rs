pub mod position;

use crate::{Client, segment};
use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, hash::Hash, sync::Arc};
use uuid::Uuid;

const MAX_SAFE_COUNTER: u64 = (1 << 53) - 1;

#[derive(Clone, Copy)]
pub enum Namespace {
    Bots,
    Workspaces,
}

impl Namespace {
    fn path(self) -> &'static str {
        match self {
            Self::Bots => "/v1/sync/bot-sections",
            Self::Workspaces => "/v1/sync/workspace-sections",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Section {
    pub id: Uuid,
    pub name: String,
    pub position: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(try_from = "Document")]
pub struct Sections {
    pub items: Vec<Section>,
    records: Arc<Records>,
    last: Option<Clock>,
}

#[derive(Clone, Default)]
struct Records {
    sections: HashMap<Uuid, Record<Section>>,
    members: HashMap<String, Record<Uuid>>,
}

#[derive(Clone)]
struct Record<T> {
    timestamp: Timestamp,
    value: Option<T>,
}

#[derive(Deserialize, Clone, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "camelCase")]
struct Timestamp {
    #[serde(flatten)]
    clock: Clock,
    #[serde(default)]
    device_id: String,
}

#[derive(Deserialize, Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "camelCase")]
struct Clock {
    wall_ms: i64,
    counter: u64,
}

#[derive(Deserialize)]
struct Document {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    key: String,
    #[serde(default)]
    value: Value,
    #[serde(default)]
    deleted: bool,
    timestamp: Timestamp,
}

#[derive(Default, Serialize)]
pub struct Changes {
    entries: Vec<Value>,
    #[serde(skip)]
    after: Option<Clock>,
}

impl TryFrom<Document> for Sections {
    type Error = anyhow::Error;

    fn try_from(document: Document) -> Result<Self> {
        let mut records = Records::default();
        let mut last = None;
        for entry in document.entries {
            last = last.max(Some(entry.timestamp.clock));
            records.apply(entry);
        }
        ensure!(
            last.is_none_or(|clock| clock.wall_ms < i64::MAX || clock.counter < MAX_SAFE_COUNTER),
            "Section timestamp cannot be advanced"
        );
        Ok(Self::from_records(records, last))
    }
}

impl Sections {
    pub async fn load(client: &Client, namespace: Namespace) -> Result<Self> {
        client.get(namespace.path()).await
    }

    pub fn merged<'a>(sources: impl IntoIterator<Item = &'a Sections>) -> Sections {
        let mut sources = sources.into_iter().peekable();
        let Some(first) = sources.next() else {
            return Self::default();
        };
        if sources.peek().is_none() {
            return first.clone();
        }

        let mut records = (*first.records).clone();
        let mut last = first.last;
        for source in sources {
            merge_records(&mut records.sections, &source.records.sections);
            merge_records(&mut records.members, &source.records.members);
            last = last.max(source.last);
        }
        Self::from_records(records, last)
    }

    fn from_records(records: Records, last: Option<Clock>) -> Self {
        let mut items: Vec<_> = records
            .sections
            .values()
            .filter_map(|r| r.value.clone())
            .collect();
        items.sort_by(|a, b| (&a.position, a.id).cmp(&(&b.position, b.id)));
        Self {
            items,
            records: Arc::new(records),
            last,
        }
    }

    pub fn observe(&mut self, other: &Self) {
        self.last = self.last.max(other.last);
    }

    pub fn membership(&self, member: &str) -> Option<Uuid> {
        let record = if member.bytes().any(|b| b.is_ascii_uppercase()) {
            self.records.members.get(&member.to_ascii_lowercase())
        } else {
            self.records.members.get(member)
        }?;
        record.value.filter(|id| self.get(*id).is_some())
    }

    pub fn get(&self, id: Uuid) -> Option<&Section> {
        self.records.sections.get(&id)?.value.as_ref()
    }

    fn changes(&self) -> Changes {
        Changes {
            after: self.last,
            ..Changes::default()
        }
    }

    pub fn create(&self, id: Uuid, name: &str, moving: Option<&str>) -> Result<Changes> {
        let last = self.items.last().map(|s| s.position.as_str());
        let position =
            position::between(last, None, &id.to_string()).context("Cannot place the section")?;
        let mut changes = self.changes();
        changes.section(id, name, &position)?;
        if let Some(member) = moving {
            changes.member(member, Some(id));
        }
        Ok(changes)
    }

    pub fn rename(&self, id: Uuid, name: &str) -> Result<Changes> {
        let section = self.get(id).context("The section no longer exists")?;
        let mut changes = self.changes();
        if name.trim() != section.name {
            changes.section(id, name, &section.position)?;
        }
        Ok(changes)
    }

    pub fn delete(&self, id: Uuid) -> Changes {
        let mut changes = self.changes();
        if self.get(id).is_none() {
            return changes;
        }
        for (member, section) in &self.records.members {
            if section.value == Some(id) {
                changes.member(member, None);
            }
        }
        changes.write(format!("section:{id}"), Value::Null);
        changes
    }

    pub fn move_member(&self, member: &str, to: Option<Uuid>) -> Changes {
        let mut changes = self.changes();
        if self.membership(member) != to && to.is_none_or(|id| self.get(id).is_some()) {
            changes.member(member, to);
        }
        changes
    }

    pub fn reorder(&self, id: Uuid, index: usize) -> Result<Changes> {
        let moving = self.get(id).context("The section no longer exists")?;
        let others: Vec<_> = self.items.iter().filter(|s| s.id != id).collect();
        let index = index.min(others.len());
        if self.items[index].id == id {
            return Ok(Changes::default());
        }
        let lower = index.checked_sub(1).map(|i| others[i].position.as_str());
        let upper = others.get(index).map(|s| s.position.as_str());
        let position =
            position::between(lower, upper, &id.to_string()).context("Cannot move the section")?;
        let mut changes = self.changes();
        changes.section(id, &moving.name, &position)?;
        Ok(changes)
    }

    pub fn stamp(&mut self, changes: &mut Changes, now: i64, device: Uuid) {
        for entry in &mut changes.entries {
            let next = Clock::next(self.last.max(changes.after), now);
            self.last = Some(next);
            entry["timestamp"] = json!({
                "deviceId": device, "wallMs": next.wall_ms, "counter": next.counter
            });
        }
    }
}

impl Clock {
    fn next(last: Option<Self>, now: i64) -> Self {
        let Some(last) = last.filter(|last| now <= last.wall_ms) else {
            return Self {
                wall_ms: now,
                counter: 0,
            };
        };
        if last.counter >= MAX_SAFE_COUNTER && last.wall_ms < i64::MAX {
            return Self {
                wall_ms: last.wall_ms + 1,
                counter: 0,
            };
        }
        Self {
            wall_ms: last.wall_ms,
            counter: last.counter + 1,
        }
    }
}

impl Records {
    fn apply(&mut self, entry: Entry) {
        let Some((kind, key)) = entry.key.split_once(':') else {
            return;
        };
        let timestamp = entry.timestamp;
        let live = (!entry.deleted).then_some(&entry.value);
        match kind {
            "section" => {
                let Ok(id) = key.parse() else { return };
                if newer(&self.sections, &id, &timestamp) {
                    let value = live.and_then(|v| Section::parse(id, v));
                    self.sections.insert(id, Record { timestamp, value });
                }
            }
            "member" if !key.is_empty() => {
                let member = key.to_ascii_lowercase();
                if newer(&self.members, &member, &timestamp) {
                    let value = live.and_then(|v| v.get("section")?.as_str()?.parse().ok());
                    self.members.insert(member, Record { timestamp, value });
                }
            }
            _ => {}
        }
    }
}

fn newer<K: Eq + Hash, T>(records: &HashMap<K, Record<T>>, key: &K, timestamp: &Timestamp) -> bool {
    records
        .get(key)
        .is_none_or(|current| timestamp > &current.timestamp)
}

fn merge_records<K: Eq + Hash + Clone, T: Clone>(
    records: &mut HashMap<K, Record<T>>,
    other: &HashMap<K, Record<T>>,
) {
    for (key, record) in other {
        if newer(records, key, &record.timestamp) {
            records.insert(key.clone(), record.clone());
        }
    }
}

impl Section {
    fn parse(id: Uuid, value: &Value) -> Option<Self> {
        let name = value.get("name")?.as_str()?;
        let position = value.get("position")?.as_str()?;
        position::valid(position).then(|| Self {
            id,
            name: name.into(),
            position: position.into(),
        })
    }
}

impl Changes {
    fn section(&mut self, id: Uuid, name: &str, position: &str) -> Result<()> {
        let name = name.trim();
        ensure!(!name.is_empty(), "Enter a section name");
        self.write(
            format!("section:{id}"),
            json!({"name": name, "position": position}),
        );
        Ok(())
    }

    fn member(&mut self, member: &str, section: Option<Uuid>) {
        let value = section.map(|id| json!({"section": id})).unwrap_or_default();
        self.write(format!("member:{}", member.to_ascii_lowercase()), value);
    }

    fn write(&mut self, key: String, value: Value) {
        self.entries
            .push(json!({"key": key, "deleted": value.is_null(), "value": value}));
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub async fn save(&self, client: &Client, namespace: Namespace) -> Result<Option<Sections>> {
        if self.is_empty() {
            return Ok(None);
        }
        client.put(namespace.path(), self).await.map(Some)
    }
}

#[derive(Clone)]
pub struct Order {
    pub workspace: String,
    pub position: String,
    pub revision: u64,
}

impl Order {
    pub fn body(&self) -> serde_json::Value {
        json!({"sidebarOrder":{"position": self.position, "expectedRevision": self.revision}})
    }

    pub async fn save(self, client: &Client) -> Result<()> {
        let path = format!("/v1/workspaces/{}", segment(&self.workspace));
        client
            .patch::<serde_json::Value>(&path, &self.body())
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
