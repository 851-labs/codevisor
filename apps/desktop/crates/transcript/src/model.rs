pub(crate) mod event;
mod hydration;
mod refresh;
#[cfg(test)]
mod refresh_tests;
mod runner;
mod tools;

use crate::api::{Details, Item, Page};
use crate::bot_history::{Author, Bubble};
use crate::segments::{self, Projection, Segment};
use crate::tool::{Tool, string};
use anyhow::{Result, ensure};
use chrono::{DateTime, Utc};
use event::EventMarker;
use serde_json::Value;
use std::sync::OnceLock;
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

pub(crate) type Key = (u64, String);

#[derive(Clone)]
pub(crate) struct Block {
    pub revision: u64,
    pub parent: Option<String>,
    pub content: Content,
}

#[derive(Clone)]
pub(crate) enum Content {
    Text(Message),
    Tool(Arc<Tool>),
    Compaction(String),
}

#[derive(Clone)]
pub(crate) struct Message {
    pub text: String,
    units: u64,
    generation: u64,
    pub phase: String,
}

impl Message {
    fn new(text: String, generation: u64, phase: String) -> Self {
        Self {
            units: text.encode_utf16().count() as u64,
            text,
            generation,
            phase,
        }
    }

    fn patch(&mut self, payload: &Value) -> Result<()> {
        let offset = payload["offset"].as_u64().unwrap_or_default();
        let generation = payload["generation"].as_u64().unwrap_or_default();
        let delta = payload["text"].as_str().unwrap_or_default();
        let end = offset.saturating_add(delta.encode_utf16().count() as u64);
        ensure!(
            Some(end) == payload["totalLength"].as_u64(),
            "Truncated message patch"
        );
        if offset == 0 {
            ensure!(generation >= self.generation, "Stale message generation");
            self.text.clear();
        } else {
            ensure!(
                offset == self.units && generation == self.generation,
                "Missing message prefix"
            );
        }
        self.text.push_str(delta);
        self.units = end;
        self.generation = generation;
        if let Some(phase) = payload["phase"].as_str() {
            self.phase = phase.to_owned();
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Turn {
    pub item: Item,
    pub bubble: Option<Box<Bubble>>,
    pub event: Option<Arc<EventMarker>>,
    pub blocks: BTreeMap<Key, Arc<Block>>,
    pub earlier: Option<String>,
    pub plan_at: Option<u64>,
    pub thinking: bool,
    pub thinking_agents: HashSet<String>,
    pub mirrored_agents: Option<HashSet<String>>,
    progress: refresh::Progress,
    bodies: hydration::Bodies,
    tools: OnceLock<Arc<tools::Index>>,
    segments: OnceLock<Projection>,
}

impl Turn {
    pub fn new(mut item: Item) -> Self {
        let mut blocks = BTreeMap::new();
        if item.role == "assistant" && (!item.text.is_empty() || item.text_resource.is_some()) {
            let key = Self::summary_key(&item);
            let text = Message::new(
                std::mem::take(&mut item.text),
                item.text_generation.unwrap_or_default(),
                item.phase.take().unwrap_or_default(),
            );
            blocks.insert(
                key,
                Arc::new(Block {
                    revision: item.text_revision.unwrap_or_default(),
                    parent: None,
                    content: Content::Text(text),
                }),
            );
        }
        let earlier = (item.role == "assistant" && item.has_details && item.compaction.is_none())
            .then(|| "latest".to_owned());
        let thinking = item.is_generating && blocks.is_empty() && !item.has_details;
        Self {
            event: EventMarker::from_item(&item).map(Arc::new),
            progress: refresh::Progress::new(item.revision),
            bodies: Default::default(),
            bubble: None,
            item,
            blocks,
            earlier,
            plan_at: None,
            thinking,
            thinking_agents: HashSet::new(),
            mirrored_agents: None,
            tools: OnceLock::new(),
            segments: OnceLock::new(),
        }
    }

    pub fn bot_message(item: Item, author: Option<Author>) -> Self {
        let mut bubble = Bubble::new(&item, author);
        let mut turn = Self::new(item);
        if let Some((_, response)) = turn.response() {
            let mut projection = segments::project(&response.text, &turn.item.attachments, false);
            bubble.split(&response.text, &mut projection);
            turn.segments = OnceLock::from(projection);
        }
        turn.bubble = Some(Box::new(bubble));
        turn
    }

    pub fn is_fork(&self) -> bool {
        self.item.role == "user" && self.item.origin.as_deref() == Some("fork")
    }

    pub fn is_marker(&self) -> bool {
        self.event.is_some() || self.is_fork()
    }

    pub fn segments(&self) -> &[Segment] {
        &self.projection().parts
    }

    pub fn end_question_section(&mut self) {
        if self.item.is_generating {
            self.segments.take();
            self.item.is_generating = false;
        }
        self.thinking = false;
    }

    pub fn projection(&self) -> &Projection {
        self.segments.get_or_init(|| {
            let text = self.response().map_or("", |(_, msg)| msg.text.as_str());
            segments::answer(text, &self.item.attachments, self.item.is_generating)
        })
    }

    fn include_generated_images(&mut self) {
        for block in self.blocks.values() {
            if block.parent.is_none()
                && let Content::Tool(tool) = &block.content
                && let Some(image) = &tool.generated
                && !self
                    .item
                    .attachments
                    .iter()
                    .any(|a| a.file_id == image.file_id)
            {
                self.item.attachments.push(image.clone());
            }
        }
    }

    pub fn details(&mut self, page: Details) -> Result<()> {
        if page.item_id != self.item.id || page.revision.is_some_and(|r| r < self.item.revision) {
            return Ok(());
        }
        if page.revision.is_none() {
            self.bodies = Default::default();
        }
        self.progress.details(&page);
        for entry in page.entries {
            self.apply(
                (entry.position, entry.key),
                entry.revision,
                &entry.payload,
                false,
            )?;
        }
        self.earlier = page.previous_before;
        self.finish_hydration();
        Ok(())
    }

    pub fn live(&mut self, revision: u64, payload: &Value) -> Result<()> {
        let update = payload["sessionUpdate"].as_str().unwrap_or_default();
        let parent = payload["parentToolCallId"].as_str();
        if parent.is_none() {
            self.thinking = update == "agent_thought_chunk";
        }
        if update == "agent_thought_chunk" {
            self.progress.live(revision, payload);
            if let Some(parent) = parent {
                self.thinking_agents.insert(parent.to_owned());
            }
            return Ok(());
        }
        if let Some(parent) = parent {
            self.thinking_agents.remove(parent);
        }
        let key = match update {
            "tool_call" | "tool_call_update" => format!("tool:{}", string(payload, "toolCallId")),
            "agent_message_patch" => Self::message_key(payload),
            "context_compaction" => format!("compaction:{}", string(payload, "compactionId")),
            _ => update.to_owned(),
        };
        let position = payload["statePosition"].as_u64().unwrap_or(revision);
        self.apply((position, key), revision, payload, true)?;
        self.progress.live(revision, payload);
        Ok(())
    }

    fn message_key(payload: &Value) -> String {
        payload["detailResource"]["entryKey"]
            .as_str()
            .or(payload["messageId"].as_str())
            .unwrap_or_default()
            .to_owned()
    }

    pub fn has_prefix(&self, payload: &Value) -> bool {
        let Some(position) = payload["statePosition"].as_u64() else {
            return false;
        };
        self.blocks
            .get(&(position, Self::message_key(payload)))
            .is_some_and(|block| {
                matches!(&block.content, Content::Text(message)
                if Some(message.units) == payload["offset"].as_u64()
                    && message.generation == payload["generation"].as_u64().unwrap_or_default())
            })
    }

    fn apply(&mut self, key: Key, revision: u64, payload: &Value, live: bool) -> Result<()> {
        let old = self.blocks.get(&key);
        if let Some(block) = old
            && block.revision >= revision
            && (block.revision > revision
                || live
                || !matches!(&block.content, Content::Tool(tool) if tool.is_header()))
        {
            return Ok(());
        }
        self.segments.take();
        let parent = payload["parentToolCallId"].as_str().map(str::to_owned);
        if (old.is_none() && parent.is_some())
            || matches!(
                payload["sessionUpdate"].as_str(),
                Some("tool_call" | "tool_call_update" | "question_resolved")
            )
        {
            self.tools.take();
        }
        let content = match payload["sessionUpdate"].as_str().unwrap_or_default() {
            "agent_message_patch" => {
                let block = self.blocks.entry(key).or_insert_with(|| {
                    Arc::new(Block {
                        revision: 0,
                        parent,
                        content: Content::Text(Message::new(String::new(), 0, String::new())),
                    })
                });
                let block = Arc::make_mut(block);
                if let Content::Text(message) = &mut block.content {
                    message.patch(payload)?;
                    block.revision = revision;
                    if live
                        && block.parent.is_none()
                        && let Some(files) = payload.get("attachments")
                    {
                        self.item.attachments = serde_json::from_value(files.clone())?;
                        self.include_generated_images();
                    }
                }
                return Ok(());
            }
            "tool_call" | "tool_call_update" => {
                Content::Tool(self.bodies.resolve(&key, revision, payload, live))
            }
            "question_resolved" => {
                let Some(tool) = crate::interaction::plan_step(payload) else {
                    return Ok(());
                };
                Content::Tool(Arc::new(tool))
            }
            "context_compaction" => Content::Compaction(string(payload, "status")),
            "plan_document" => {
                self.plan_at = Some(key.0);
                return Ok(());
            }
            _ => return Ok(()),
        };
        let generated = matches!(&content, Content::Tool(tool) if tool.generated.is_some());
        self.blocks.insert(
            key,
            Arc::new(Block {
                revision,
                parent,
                content,
            }),
        );
        if generated {
            self.include_generated_images();
        }
        Ok(())
    }

    pub fn response(&self) -> Option<(&Key, &Message)> {
        if self.mirrored_agents.is_some() {
            let (key, block) = self.blocks.last_key_value()?;
            return match &block.content {
                Content::Text(message)
                    if !self.item.is_generating && !message.text.trim().is_empty() =>
                {
                    Some((key, message))
                }
                _ => None,
            };
        }
        let mut latest = None;
        let mut later_work = false;
        for (key, block) in self.blocks.iter().rev() {
            if block.parent.is_some() {
                continue;
            }
            if let Content::Text(msg) = &block.content {
                if msg.text.trim().is_empty() {
                    continue;
                }
                latest.get_or_insert((key, msg));
                if msg.phase != "commentary" {
                    if self.item.is_generating && later_work && msg.phase != "final" {
                        return None;
                    }
                    return Some((key, msg));
                }
            }
            later_work = true;
        }
        if self.item.is_generating {
            None
        } else {
            latest
        }
    }

    pub fn live_work(&self) -> bool {
        self.item.is_generating && self.response().is_none_or(|(_, m)| m.phase != "final")
    }
}

#[derive(Default, Clone)]
pub(crate) struct History {
    pub turns: Vec<Arc<Turn>>,
    pub setups: Vec<Arc<crate::setup::Setup>>,
    pub before: Option<String>,
    pub retry_blocked: bool,
    pub recovery: crate::accounts::Recovery,
    pub active_agents: crate::subagent::ActiveAgents,
    pub questions: crate::interaction::Questions,
}

impl History {
    pub fn snapshot(&mut self, page: Page) {
        self.snapshot_at(page, Utc::now());
    }

    pub(crate) fn snapshot_at(&mut self, page: Page, observed: DateTime<Utc>) {
        if !self.questions.accepts(page.event_cursor) {
            return;
        }
        self.recovery.snapshot(&page);
        self.active_agents = page.background_tasks;
        self.retry_blocked =
            page.has_newer || page.update_gate.is_some() || page.auto_resume.is_some();
        let request = crate::question::Request::active(
            page.pending_question,
            page.pending_plan_approval.unwrap_or_default(),
        );
        self.questions
            .update(page.event_cursor, request.map(Arc::new));
        self.setups = page
            .setup_activities
            .into_iter()
            .map(|s| s.prepare(&self.setups))
            .collect();
        let mut old = std::mem::take(&mut self.turns);
        let overlap = page
            .items
            .first()
            .and_then(|head| old.iter().position(|turn| turn.item.id == head.id));
        let keep = if page.next_before.is_some() {
            overlap.unwrap_or_default()
        } else {
            0
        };
        if keep == 0 {
            self.before = page.next_before;
        }
        let latest = old.split_off(keep);
        self.turns = old;
        for mut item in page.items {
            let previous = latest.iter().find(|t| t.same_item(&item));
            if let Some(turn) = previous
                && turn.same_snapshot(&item)
            {
                self.turns.push(turn.clone());
                continue;
            }
            if item.role == "assistant" {
                let local = previous
                    .and_then(|turn| turn.item.started_at.as_deref())
                    .and_then(|date| date.parse::<DateTime<Utc>>().ok());
                let remote = item
                    .started_at
                    .as_deref()
                    .and_then(|date| date.parse::<DateTime<Utc>>().ok());
                if let Some(start) = local
                    .filter(|start| remote.is_none_or(|other| item.is_generating && *start < other))
                {
                    item.started_at = Some(start.to_rfc3339());
                } else if item.is_generating && remote.is_none() {
                    item.started_at = Some(observed.to_rfc3339());
                }
            }
            let mut turn = Turn::from_page(item, page.event_cursor);
            if let Some(previous) = previous {
                turn.restore_work(previous);
            }
            self.turns.push(Arc::new(turn));
        }
        self.settle_pending();
    }

    pub fn prepend(&mut self, page: Page) {
        let first = self.turns.first().map(|t| t.item.sequence);
        let mut older: Vec<_> = page
            .items
            .into_iter()
            .filter(|i| first.is_none_or(|n| i.sequence < n))
            .map(|i| Arc::new(Turn::from_page(i, page.event_cursor)))
            .collect();
        self.before = page
            .next_before
            .filter(|cursor| Some(cursor) != self.before.as_ref() && !older.is_empty());
        older.append(&mut self.turns);
        self.turns = older;
        self.settle_pending();
    }

    pub fn turn_mut(&mut self, id: &str) -> Option<&mut Turn> {
        self.turns
            .iter_mut()
            .rev()
            .find(|t| t.item.id == id)
            .map(Arc::make_mut)
    }
}
