use crate::api::{Details, Item, Page};
use crate::tool::{Tool, string};
use anyhow::{Result, ensure};
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};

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
    pub blocks: BTreeMap<Key, Arc<Block>>,
    pub earlier: Option<String>,
    pub plan_at: Option<u64>,
    pub thinking: bool,
}

impl Turn {
    pub fn new(mut item: Item) -> Self {
        let mut blocks = BTreeMap::new();
        if item.role == "assistant" && (!item.text.is_empty() || item.text_resource.is_some()) {
            let key = item
                .text_resource
                .as_ref()
                .map(|r| r.entry_key.clone())
                .or_else(|| item.message_id.clone())
                .unwrap_or_default();
            let text = Message::new(
                std::mem::take(&mut item.text),
                item.text_generation.unwrap_or_default(),
                item.phase.take().unwrap_or_default(),
            );
            blocks.insert(
                (item.text_position.unwrap_or_default(), key),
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
            item,
            blocks,
            earlier,
            plan_at: None,
            thinking,
        }
    }

    pub fn details(&mut self, page: Details) -> Result<()> {
        for entry in page.entries {
            self.apply(
                (entry.position, entry.key),
                entry.revision,
                &entry.payload,
                false,
            )?;
        }
        self.earlier = page.previous_before;
        Ok(())
    }

    pub fn live(&mut self, revision: u64, payload: &Value) -> Result<()> {
        let update = payload["sessionUpdate"].as_str().unwrap_or_default();
        self.thinking = update == "agent_thought_chunk";
        if self.thinking {
            return Ok(());
        }
        let key = match update {
            "tool_call" | "tool_call_update" => format!("tool:{}", string(payload, "toolCallId")),
            "agent_message_patch" => payload["detailResource"]["entryKey"]
                .as_str()
                .or(payload["messageId"].as_str())
                .unwrap_or_default()
                .to_owned(),
            "context_compaction" => format!("compaction:{}", string(payload, "compactionId")),
            _ => update.to_owned(),
        };
        let position = payload["statePosition"].as_u64().unwrap_or(revision);
        self.apply((position, key), revision, payload, true)
    }

    fn apply(&mut self, key: Key, revision: u64, payload: &Value, live: bool) -> Result<()> {
        let old = self.blocks.get(&key);
        if let Some(block) = old
            && block.revision >= revision
        {
            // A reverse page may have supplied just the parent tool header.
            if block.revision > revision
                || live
                || !matches!(&block.content,Content::Tool(tool) if tool.parts.is_empty())
            {
                return Ok(());
            }
        }
        let parent = payload["parentToolCallId"].as_str().map(str::to_owned);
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
                    }
                }
                return Ok(());
            }
            "tool_call" | "tool_call_update" => {
                let tool = Tool::new(payload);
                if live
                    && parent.is_none()
                    && tool.kind == "image_generation"
                    && let Some(file) = payload["rawOutput"].get("attachment")
                {
                    let image: crate::api::Attachment = serde_json::from_value(file.clone())?;
                    if !self
                        .item
                        .attachments
                        .iter()
                        .any(|a| a.file_id == image.file_id)
                    {
                        self.item.attachments.push(image);
                    }
                }
                Content::Tool(Arc::new(tool))
            }
            "context_compaction" => Content::Compaction(string(payload, "status")),
            "plan_document" => {
                self.plan_at = Some(key.0);
                return Ok(());
            }
            _ => return Ok(()),
        };
        self.blocks.insert(
            key,
            Arc::new(Block {
                revision,
                parent,
                content,
            }),
        );
        Ok(())
    }

    pub fn response(&self) -> Option<(&Key, &Message)> {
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

    pub fn install_tool(&mut self, key: &Key, revision: u64, tool: Arc<Tool>) {
        if let Some(block) = self.blocks.get_mut(key)
            && revision == block.revision
        {
            Arc::make_mut(block).content = Content::Tool(tool);
        }
    }
}

#[derive(Default, Clone)]
pub(crate) struct History {
    pub turns: Vec<Arc<Turn>>,
    pub setups: Vec<Arc<crate::setup::Setup>>,
    pub before: Option<String>,
    pub waiting: bool,
}

impl History {
    pub fn snapshot(&mut self, page: Page) {
        self.waiting = page.pending_question.is_some();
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
        for item in page.items {
            if let Some(turn) = latest.iter().find(|t| {
                t.item.id == item.id
                    && t.item.revision == item.revision
                    && !item.is_generating
                    && !t.item.is_generating
            }) {
                self.turns.push(turn.clone());
            } else {
                self.turns.push(Arc::new(Turn::new(item)));
            }
        }
    }

    pub fn prepend(&mut self, page: Page) {
        let first = self.turns.first().map(|t| t.item.sequence);
        let mut older: Vec<_> = page
            .items
            .into_iter()
            .filter(|i| first.is_none_or(|n| i.sequence < n))
            .map(|i| Arc::new(Turn::new(i)))
            .collect();
        self.before = page
            .next_before
            .filter(|cursor| Some(cursor) != self.before.as_ref() && !older.is_empty());
        older.append(&mut self.turns);
        self.turns = older;
    }

    pub fn turn_mut(&mut self, id: &str) -> Option<&mut Turn> {
        self.turns
            .iter_mut()
            .rev()
            .find(|t| t.item.id == id)
            .map(Arc::make_mut)
    }
}
