use crate::{
    AutoResume,
    interaction::{self, Interaction},
    plugin::{self, AppAttribution, PluginApp},
    question,
};
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use futures_util::{StreamExt, TryStreamExt, stream};
use serde::Deserialize;
use serde_json::Value;
use std::{sync::Arc, time::Duration};

#[derive(Clone)]
pub(crate) struct Api {
    pub client: Client,
    pub session: String,
    subagent: bool,
    root: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    pub items: Vec<Item>,
    pub next_before: Option<String>,
    #[serde(default)]
    pub has_newer: bool,
    pub update_gate: Option<serde::de::IgnoredAny>,
    pub auto_resume: Option<AutoResume>,
    #[serde(default)]
    pub background_tasks: crate::subagent::ActiveAgents,
    pub event_cursor: u64,
    #[serde(default)]
    pub setup_activities: Vec<crate::setup::Setup>,
    pub pending_question: Option<question::Request>,
    pub pending_plan_approval: Option<bool>,
}

#[derive(Debug)]
pub(crate) struct SessionMismatch;

impl std::fmt::Display for SessionMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Transcript does not belong to this chat")
    }
}

impl std::error::Error for SessionMismatch {}

impl Page {
    pub fn validate_session(&self, session: &str) -> Result<()> {
        ensure!(
            !session.is_empty()
                && self
                    .items
                    .iter()
                    .all(|item| item.session_id.eq_ignore_ascii_case(session)),
            SessionMismatch
        );
        Ok(())
    }

    pub(crate) fn inline_only(mut self) -> Self {
        for item in &mut self.items {
            item.has_details = false;
        }
        for setup in &mut self.setup_activities {
            setup.resource = None;
        }
        self
    }
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Item {
    pub id: String,
    #[serde(default)]
    pub session_id: String,
    pub sequence: u64,
    pub revision: u64,
    pub role: String,
    pub origin: Option<String>,
    pub attribution: Option<AppAttribution>,
    pub sent_by_agent_id: Option<String>,
    pub sent_by_agent_machine_id: Option<String>,
    pub text: String,
    pub message_id: Option<String>,
    pub phase: Option<String>,
    pub text_resource: Option<Resource>,
    #[serde(skip)]
    pub unavailable: Vec<Resource>,
    pub text_position: Option<u64>,
    pub text_revision: Option<u64>,
    pub text_generation: Option<u64>,
    pub plan_document: Option<String>,
    pub plan_resource: Option<Resource>,
    pub is_generating: bool,
    pub has_details: bool,
    pub created_at: Option<String>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub plan_proposed_at: Option<String>,
    pub plan_resumed_at: Option<String>,
    pub stop_reason: Option<String>,
    pub stop_kind: Option<String>,
    pub stop_detail: Option<String>,
    #[serde(default)]
    pub retryable: bool,
    pub compaction: Option<String>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    #[serde(default, deserialize_with = "plugin::apps")]
    pub apps: Vec<PluginApp>,
    #[serde(default, deserialize_with = "interaction::setups")]
    pub setup_requests: Vec<Arc<Interaction>>,
    #[serde(default, deserialize_with = "interaction::questions")]
    pub interactions: Vec<Arc<Interaction>>,
    #[serde(default, deserialize_with = "interaction::plugins")]
    pub plugin_setups: Vec<Arc<Interaction>>,
}

impl Item {
    pub fn same_snapshot(&self, other: &Self) -> bool {
        !self.is_generating
            && !other.is_generating
            && self.revision == other.revision
            && self.role == other.role
            && self.session_id == other.session_id
            && self.has_details == other.has_details
            && self.unavailable == other.unavailable
            && self.compaction == other.compaction
            && self.sequence == other.sequence
            && self.origin == other.origin
            && self.created_at == other.created_at
            && self.cards().eq(other.cards())
            && self.apps == other.apps
            && self.attribution == other.attribution
            && self.sent_by_agent_id == other.sent_by_agent_id
            && self.sent_by_agent_machine_id == other.sent_by_agent_machine_id
            && self.retryable == other.retryable
            && self.stop_kind == other.stop_kind
            && self.stop_reason == other.stop_reason
            && self.stop_detail == other.stop_detail
            && (self.role != "user"
                || (self.message_id == other.message_id
                    && self.text == other.text
                    && self.text_resource == other.text_resource
                    && self.attachments == other.attachments))
    }

    pub fn cards(&self) -> impl Iterator<Item = &Arc<Interaction>> {
        self.setup_requests
            .iter()
            .chain(&self.interactions)
            .chain(&self.plugin_setups)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub file_id: String,
    pub name: String,
    pub mime_type: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub size_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Details {
    pub item_id: String,
    pub revision: Option<u64>,
    pub entries: Vec<Entry>,
    pub previous_before: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct Entry {
    pub key: String,
    pub position: u64,
    pub revision: u64,
    pub payload: Value,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Resource {
    pub item_id: String,
    pub entry_key: String,
    fields: Vec<Field>,
}

impl Resource {
    pub fn contains_text(&self, item: &Item) -> bool {
        self.contains_units(&item.id, item.text.encode_utf16().count() as u64)
    }

    pub fn contains_units(&self, item_id: &str, units: u64) -> bool {
        self.item_id == item_id
            && self.fields.iter().any(|field| {
                field.name == "text"
                    && field.encoding == "text"
                    && units * 2 == field.size_bytes as u64
            })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
struct Field {
    name: String,
    revision: u64,
    encoding: String,
    size_bytes: usize,
    page_count: Option<usize>,
    generation: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Body {
    revision: u64,
    encoding: String,
    text: String,
    position: usize,
    next_position: Option<usize>,
}

impl Api {
    pub fn new(client: Client, id: &str, subagent: bool) -> Self {
        Self {
            client,
            session: id.into(),
            subagent,
            root: format!("/v1/sessions/{}", segment(id)),
        }
    }

    pub fn socket_path(&self, cursor: u64) -> String {
        format!("{}/events/socket?since={cursor}&sync=1", self.root)
    }

    pub async fn conversation(&self, before: Option<u64>) -> Result<crate::bot_history::Page> {
        let mut path = format!("{}/conversation?limit=50", self.root);
        if let Some(sequence) = before {
            path.push_str(&format!("&before={sequence}"));
        }
        tokio::time::timeout(Duration::from_secs(30), self.client.get(&path)).await?
    }

    async fn get<T: serde::de::DeserializeOwned>(&self, suffix: &str) -> Result<T> {
        let path = format!("{}/transcript{suffix}", self.root);
        tokio::time::timeout(Duration::from_secs(30), self.client.get(&path)).await?
    }

    async fn deferred<T: serde::de::DeserializeOwned>(&self, suffix: &str) -> Result<T> {
        ensure!(
            self.client.supports_transcript_details(),
            "This runner only provides inline transcript content"
        );
        self.get(suffix).await
    }

    async fn snapshot(&self, before: Option<&str>) -> Result<Page> {
        let query = match before {
            Some(cursor) => format!("?limit=32&before={}", segment(cursor)),
            None => "?limit=32".to_owned(),
        };
        let page: Page = self.get(&query).await?;
        page.validate_session(&self.session)?;
        Ok(page)
    }

    pub async fn conversation_context(&self, before: Option<&str>) -> Result<Page> {
        let mut page = self.snapshot(before).await?;
        for item in &mut page.items {
            if item.origin.as_deref() == Some("event")
                && let Some(resource) = &item.text_resource
            {
                self.complete(resource, &mut item.text).await?;
            }
        }
        Ok(page)
    }

    pub async fn page(&self, before: Option<&str>) -> Result<Page> {
        let mut page = self.snapshot(before).await?;
        if !self.client.supports_transcript_details() {
            return Ok(page.inline_only());
        }
        if self.subagent {
            return Ok(page);
        }
        stream::iter(&mut page.items)
            .for_each_concurrent(4, |item| async move {
                if let Some(resource) = &item.text_resource
                    && self.complete(resource, &mut item.text).await.is_err()
                {
                    item.unavailable.push(resource.clone());
                }
                if let (Some(resource), Some(plan)) = (&item.plan_resource, &mut item.plan_document)
                    && self.complete(resource, plan).await.is_err()
                {
                    item.unavailable.push(resource.clone());
                }
            })
            .await;
        Ok(page)
    }

    pub async fn details(&self, id: &str, cursor: &str) -> Result<Details> {
        let path = format!("/{}/details?after={}", segment(id), segment(cursor));
        let mut page: Details = self.deferred(&path).await?;
        ensure!(
            page.item_id == id && page.previous_before.as_deref() != Some(cursor),
            "Invalid detail cursor"
        );
        if self.subagent {
            page.entries
                .retain(|entry| crate::subagent::includes(&entry.payload));
        }
        for entry in &mut page.entries {
            if entry.payload["sessionUpdate"] == "agent_message_patch" {
                self.complete_patch(&mut entry.payload, false).await?;
            }
        }
        Ok(page)
    }

    pub async fn complete_patch(&self, payload: &mut Value, missing_prefix: bool) -> Result<()> {
        if self.subagent && !crate::subagent::includes(payload) {
            return Ok(());
        }
        let offset = payload["offset"].as_u64().unwrap_or_default();
        let total = payload["totalLength"].as_u64().unwrap_or_default();
        let len = payload["text"]
            .as_str()
            .unwrap_or_default()
            .encode_utf16()
            .count();
        if missing_prefix || offset.saturating_add(len as u64) < total {
            self.hydrate(payload, false).await?;
            payload["offset"] = 0.into();
        }
        Ok(())
    }

    pub async fn message_body(&self, resource: &Resource) -> Result<String> {
        let mut text = String::new();
        self.complete(resource, &mut text).await?;
        Ok(text)
    }

    pub async fn log(&self, resource: &Resource) -> Result<crate::output::Output> {
        let text = self.message_body(resource).await?;
        Ok(crate::output::Output::new("Logs", text, ""))
    }

    async fn complete(&self, resource: &Resource, text: &mut String) -> Result<()> {
        if let Some(field) = resource.fields.iter().find(|f| f.name == "text")
            && text.encode_utf16().count() < field.size_bytes / 2
        {
            *text = self.field(resource, field).await?;
        }
        Ok(())
    }

    pub async fn hydrate(&self, payload: &mut Value, agent_input: bool) -> Result<()> {
        let resource: Resource = serde_json::from_value(payload["detailResource"].clone())?;
        for field in &resource.fields {
            if agent_input && !matches!(field.name.as_str(), "rawInput" | "_meta") {
                continue;
            }
            let text = self.field(&resource, field).await?;
            payload[&field.name] = if field.encoding == "json" {
                serde_json::from_str(&text)?
            } else {
                Value::String(text)
            };
        }
        if agent_input && let Some(fields) = payload["detailResource"]["fields"].as_array_mut() {
            fields.retain(|field| !matches!(field["name"].as_str(), Some("rawInput" | "_meta")));
            if !fields.is_empty() {
                return Ok(());
            }
        }
        if payload["sessionUpdate"] != "agent_message_patch" {
            payload.as_object_mut().unwrap().remove("detailResource");
        }
        Ok(())
    }

    async fn field(&self, resource: &Resource, field: &Field) -> Result<String> {
        let base = format!(
            "/{}/body?key={}&field={}&position=",
            segment(&resource.item_id),
            segment(&resource.entry_key),
            segment(&field.name)
        );
        let block = |position: usize| {
            let path = format!("{base}{position}");
            async move {
                let body: Body = self.deferred(&path).await?;
                field.validate(position, &body)?;
                Ok::<_, anyhow::Error>(body)
            }
        };
        let mut text = String::new();
        if let Some(count) = field.page_count {
            let mut pages = stream::iter(0..count).map(block).buffered(4);
            while let Some(body) = pages.try_next().await? {
                text.push_str(&body.text);
            }
        } else {
            let mut position = 0;
            loop {
                let body = block(position).await?;
                text.push_str(&body.text);
                let Some(next) = body.next_position else {
                    break;
                };
                position = next;
            }
        }
        field.finish(text)
    }
}

impl Field {
    fn validate(&self, position: usize, body: &Body) -> Result<()> {
        ensure!(
            body.revision == self.generation.unwrap_or(self.revision),
            "Transcript body changed"
        );
        ensure!(
            body.position == position && body.next_position.is_none_or(|next| next > position),
            "Invalid body cursor"
        );
        ensure!(body.encoding == self.encoding, "Invalid body encoding");
        Ok(())
    }

    fn finish(&self, mut text: String) -> Result<String> {
        if self.name == "text" && self.generation.is_some() {
            let mut remaining = self.size_bytes / 2;
            let mut end = 0;
            for ch in text.chars() {
                if remaining == 0 {
                    break;
                }
                ensure!(remaining >= ch.len_utf16(), "Split UTF-16 character");
                remaining -= ch.len_utf16();
                end += ch.len_utf8();
            }
            ensure!(remaining == 0, "Incomplete transcript body");
            text.truncate(end);
        }
        Ok(text)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn body_stops_at_captured_utf16_length_and_rejects_stale_blocks() {
        let field: Field = serde_json::from_value(
            json!({"name":"text","encoding":"text","revision":10,"generation":2,"sizeBytes":6}),
        )
        .unwrap();
        let mut block: Body = serde_json::from_value(
            json!({"encoding":"text","text":"A🦐next","position":0,"revision":2,"nextPosition":1}),
        )
        .unwrap();
        field.validate(0, &block).unwrap();
        assert_eq!(field.finish(block.text.clone()).unwrap(), "A🦐");
        assert!(field.finish("AB🦐".into()).is_err());
        assert!(field.finish("A".into()).is_err());
        block.revision = 10;
        assert!(field.validate(0, &block).is_err());
        block.revision = 2;
        block.next_position = Some(0);
        assert!(field.validate(0, &block).is_err());
    }
}
