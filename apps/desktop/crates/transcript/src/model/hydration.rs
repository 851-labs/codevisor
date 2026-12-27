use super::{Block, Content, Key, Tool, Turn};
use crate::api::Resource;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Default)]
pub(super) struct Bodies(Arc<BTreeMap<Key, Body>>);

#[derive(Clone)]
struct Body {
    revision: u64,
    source: Arc<Value>,
    tool: Arc<Tool>,
}

impl Turn {
    pub fn install_body(&mut self, resource: &Resource, text: String) {
        if !self.item.unavailable.contains(resource) {
            return;
        }
        if self.item.plan_resource.as_ref() == Some(resource) {
            self.item.plan_document = Some(text);
        } else if self.item.text_resource.as_ref() == Some(resource) {
            if self.item.role == "user" {
                self.item.text = text;
            } else if let Some(block) = self.blocks.get_mut(&Self::summary_key(&self.item))
                && block.revision == self.item.text_revision.unwrap_or_default()
                && let Content::Text(message) = &mut Arc::make_mut(block).content
            {
                message.units = text.encode_utf16().count() as u64;
                message.text = text;
                self.segments.take();
            }
        }
        self.item.unavailable.retain(|missing| missing != resource);
    }

    pub fn install_tool(&mut self, key: &Key, revision: u64, tool: Arc<Tool>) {
        let Some(block) = self.blocks.get_mut(key) else {
            return;
        };
        let Content::Tool(header) = &block.content else {
            return;
        };
        let Some(source) = &header.deferred else {
            return;
        };
        if revision != block.revision
            || header.id != tool.id
            || header.kind != tool.kind
            || header.status != tool.status
            || source["detailResource"]["itemId"] != self.item.id.as_str()
            || source["detailResource"]["entryKey"] != key.1.as_str()
        {
            return;
        }
        if self.item.is_generating
            && tool.deferred.is_none()
            && tool.settled()
            && valid_source(source, &self.item.id, key, revision)
        {
            self.bodies.remember(key, revision, source, &tool);
        }
        self.tools.take();
        let generated = tool.generated.is_some();
        Arc::make_mut(block).content = Content::Tool(tool);
        if generated {
            self.segments.take();
            self.include_generated_images();
        }
    }

    pub(super) fn finish_hydration(&mut self) {
        if self.earlier.is_some() || self.bodies.0.is_empty() {
            return;
        }
        if self.item.is_generating {
            self.bodies.retain_loaded(&self.blocks);
        } else {
            self.bodies = Bodies::default();
        }
    }
}

impl Bodies {
    fn remember(&mut self, key: &Key, revision: u64, source: &Arc<Value>, tool: &Arc<Tool>) {
        Arc::make_mut(&mut self.0).insert(
            key.clone(),
            Body {
                revision,
                source: source.clone(),
                tool: tool.clone(),
            },
        );
    }

    pub(super) fn resolve(
        &mut self,
        key: &Key,
        revision: u64,
        payload: &Value,
        live: bool,
    ) -> Arc<Tool> {
        let Some(body) = self.0.get(key) else {
            return Arc::new(Tool::new(payload));
        };
        let same_entry = !live && revision == body.revision;
        if same_entry && same_payload(&body.source, payload) {
            return body.tool.clone();
        }
        let tool = Arc::new(Tool::new(payload));
        let parent_header = same_entry
            && tool.is_header()
            && payload["detailResource"] == body.source["detailResource"]
            && payload["parentToolCallId"] == body.source["parentToolCallId"];
        if !parent_header {
            Arc::make_mut(&mut self.0).remove(key);
        }
        tool
    }

    fn retain_loaded(&mut self, blocks: &BTreeMap<Key, Arc<Block>>) {
        Arc::make_mut(&mut self.0).retain(|key, body| {
            blocks.get(key).is_some_and(|block| {
                matches!(&block.content, Content::Tool(tool) if Arc::ptr_eq(tool, &body.tool))
            })
        });
    }
}

pub(super) fn valid_source(payload: &Value, owner: &str, key: &Key, revision: u64) -> bool {
    let resource = &payload["detailResource"];
    let Ok(resource) = Resource::deserialize(resource) else {
        return false;
    };
    !owner.is_empty()
        && key
            .1
            .strip_prefix("tool:")
            .is_some_and(|id| !id.is_empty() && payload["toolCallId"] == id)
        && resource.item_id == owner
        && resource.entry_key == key.1
        && payload.get("chatItemId").is_none_or(|id| id == owner)
        && payload
            .get("statePosition")
            .is_none_or(|p| p.as_u64() == Some(key.0))
        && payload
            .get("stateRevision")
            .is_none_or(|r| r.as_u64() == Some(revision))
        && payload["detailResource"]["fields"]
            .as_array()
            .is_some_and(|fields| !fields.is_empty())
}

fn same_payload(source: &Value, incoming: &Value) -> bool {
    if source == incoming {
        return true;
    }
    let (Some(original), Some(fresh)) = (source.as_object(), incoming.as_object()) else {
        return false;
    };
    original.contains_key("chatItemId")
        && !fresh.contains_key("chatItemId")
        && original.len() == fresh.len() + 1
        && fresh
            .iter()
            .all(|(key, value)| original.get(key) == Some(value))
}
