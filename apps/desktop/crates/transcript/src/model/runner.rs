use super::{Content, Turn};
use serde_json::Value;
use std::sync::Arc;

impl Turn {
    pub(crate) fn append_runner_text(&mut self, revision: u64, payload: &Value) -> bool {
        let Some(id) = payload["messageId"].as_str() else {
            return false;
        };
        if id.is_empty()
            || self.item.role != "assistant"
            || !self.item.is_generating
            || self.item.message_id.as_deref() != Some(id)
            || payload["parentToolCallId"].is_string()
            || payload["chatItemId"]
                .as_str()
                .is_some_and(|owner| owner != self.item.id)
            || payload["phase"] == "commentary"
            || payload.get("attachments").is_some()
        {
            return false;
        }
        let Some(resource) = &self.item.text_resource else {
            return false;
        };
        let Some(mut entry) = self.blocks.last_entry() else {
            return false;
        };
        if resource.entry_key.strip_prefix("message::") != Some(id)
            || entry.key().1 != resource.entry_key
            || entry.get().parent.is_some()
            || entry.get().revision >= revision
        {
            return false;
        }
        let Some(delta) = chunk_text(payload) else {
            return false;
        };
        let block = Arc::make_mut(entry.get_mut());
        let Content::Text(message) = &mut block.content else {
            return false;
        };
        if block.revision == self.item.text_revision.unwrap_or_default()
            && !resource.contains_units(&self.item.id, message.units)
        {
            return false;
        }
        message.text.push_str(delta);
        message.units += delta.encode_utf16().count() as u64;
        if let Some(phase) = payload["phase"].as_str() {
            message.phase = phase.to_owned();
        }
        block.revision = revision;
        self.thinking = false;
        self.segments.take();
        true
    }
}

fn chunk_text(payload: &Value) -> Option<&str> {
    if let Some(text) = payload["text"].as_str() {
        return Some(text);
    }
    let content = &payload["content"];
    if content["type"] != "text" {
        return None;
    }
    content["text"].as_str()
}
