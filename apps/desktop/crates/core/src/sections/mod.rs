pub mod position;

use crate::{Client, segment};
use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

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

#[derive(Default, Deserialize)]
#[serde(from = "Document")]
pub struct Sections {
    pub items: Vec<Section>,
    index: HashMap<Uuid, usize>,
    members: HashMap<String, Uuid>,
    last: Clock,
}

#[derive(Default, Deserialize, Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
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
    value: Value,
    #[serde(default)]
    deleted: bool,
    timestamp: Clock,
}

#[derive(Default, Serialize)]
pub struct Changes {
    entries: Vec<Value>,
}

impl From<Document> for Sections {
    fn from(document: Document) -> Self {
        let mut sections = Self::default();
        for entry in document.entries {
            sections.last = sections.last.max(entry.timestamp);
            if entry.deleted {
                continue;
            }
            if let Some(section) = entry.section() {
                sections.items.push(section);
            } else if let Some((id, section)) = entry.member() {
                sections.members.insert(id, section);
            }
        }
        sections
            .items
            .sort_by(|a, b| (&a.position, a.id).cmp(&(&b.position, b.id)));
        sections.index = sections
            .items
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id, i))
            .collect();
        sections
            .members
            .retain(|_, section| sections.index.contains_key(section));
        sections
    }
}

impl Sections {
    pub async fn load(client: &Client, namespace: Namespace) -> Result<Self> {
        client.get(namespace.path()).await
    }

    pub fn membership(&self, member: &str) -> Option<Uuid> {
        if member.bytes().any(|b| b.is_ascii_uppercase()) {
            self.members.get(&member.to_ascii_lowercase()).copied()
        } else {
            self.members.get(member).copied()
        }
    }

    pub fn get(&self, id: Uuid) -> Option<&Section> {
        self.items.get(*self.index.get(&id)?)
    }

    pub fn create(&self, id: Uuid, name: &str, moving: Option<&str>) -> Result<Changes> {
        let last = self.items.last().map(|s| s.position.as_str());
        let position =
            position::between(last, None, &id.to_string()).context("Cannot place the section")?;
        let mut changes = Changes::default();
        changes.section(id, name, &position)?;
        if let Some(member) = moving {
            changes.member(member, Some(id));
        }
        Ok(changes)
    }

    pub fn rename(&self, id: Uuid, name: &str) -> Result<Changes> {
        let section = self.get(id).context("The section no longer exists")?;
        let mut changes = Changes::default();
        if name.trim() != section.name {
            changes.section(id, name, &section.position)?;
        }
        Ok(changes)
    }

    pub fn delete(&self, id: Uuid) -> Changes {
        let mut changes = Changes::default();
        if self.get(id).is_none() {
            return changes;
        }
        for (member, section) in &self.members {
            if *section == id {
                changes.member(member, None);
            }
        }
        changes.write(format!("section:{id}"), Value::Null);
        changes
    }

    pub fn move_member(&self, member: &str, to: Option<Uuid>) -> Changes {
        let mut changes = Changes::default();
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
        let mut changes = Changes::default();
        changes.section(id, &moving.name, &position)?;
        Ok(changes)
    }

    /// Each write must be later than every observed entry, including tombstones.
    pub fn stamp(&mut self, changes: &mut Changes, now: i64, device: Uuid) {
        for entry in &mut changes.entries {
            self.last = if now > self.last.wall_ms {
                Clock {
                    wall_ms: now,
                    counter: 0,
                }
            } else {
                Clock {
                    counter: self.last.counter.saturating_add(1),
                    ..self.last
                }
            };
            entry["timestamp"] = json!({
                "deviceId": device, "wallMs": self.last.wall_ms, "counter": self.last.counter
            });
        }
    }
}

impl Entry {
    fn section(&self) -> Option<Section> {
        let id = self.key.strip_prefix("section:")?.parse().ok()?;
        let name = self.value.get("name")?.as_str()?;
        let position = self.value.get("position")?.as_str()?;
        position::valid(position).then(|| Section {
            id,
            name: name.into(),
            position: position.into(),
        })
    }

    fn member(&self) -> Option<(String, Uuid)> {
        let member = self.key.strip_prefix("member:")?.to_ascii_lowercase();
        let id = self.value.get("section")?.as_str()?.parse().ok()?;
        Some((member, id))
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
        // PUT returns the merged document, including any concurrent peer updates.
        client.put(namespace.path(), self).await.map(Some)
    }
}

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
