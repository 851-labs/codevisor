use super::reading::MessageKey;
use crate::{
    QuotedPrompt,
    api::{Item, Page},
    bot_history::Log,
    find_index,
};

pub(super) const MAX_MESSAGES: usize = 32;
pub(super) const MAX_BYTES: usize = 64 * 1024;
pub(super) const MAX_MESSAGE_BYTES: usize = 8192;

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Snapshot {
    pub(super) cursor: u64,
    pub(crate) messages: Box<[Message]>,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct Message {
    pub(super) key: Option<MessageKey>,
    pub user: bool,
    pub text: Box<str>,
}

impl Snapshot {
    pub fn is_empty(&self) -> bool {
        self.messages.is_empty()
    }

    pub fn is_valid(&self) -> bool {
        let mut remaining = MAX_BYTES;
        self.messages.len() <= MAX_MESSAGES
            && self.messages.iter().all(|m| {
                let key = m.key.as_ref().map_or(0, MessageKey::len);
                let size = key.saturating_add(m.text.len());
                if key > 256
                    || size > remaining
                    || size > MAX_MESSAGE_BYTES
                    || m.text.trim().is_empty()
                    || m.text.contains("<codevisor-event")
                {
                    return false;
                }
                remaining -= size;
                true
            })
    }

    pub(crate) fn capture(page: &Page) -> Self {
        let count = if page.has_newer { 0 } else { MAX_MESSAGES };
        let messages = page
            .items
            .iter()
            .rev()
            .take(count)
            .filter_map(|item| Message::from_text(item, &item.text));
        Self::newest(page.event_cursor, messages)
    }

    pub(crate) fn conversation(log: &Log, cursor: u64) -> Self {
        let messages = log
            .messages
            .turns
            .iter()
            .rev()
            .take(MAX_MESSAGES)
            .filter_map(|turn| {
                let bubble = turn.bubble.as_deref()?;
                if bubble.local
                    || bubble.author.is_some()
                    || bubble.delivery.is_some()
                    || turn.event.is_some()
                {
                    return None;
                }
                let text = match turn.item.role.as_str() {
                    "user" => turn.item.text.as_str(),
                    "assistant" => turn.response()?.1.text.as_str(),
                    _ => return None,
                };
                Message::from_text(&turn.item, text)
            });
        Self::newest(cursor, messages)
    }

    fn newest(cursor: u64, newest_first: impl Iterator<Item = Message>) -> Self {
        let mut messages = Vec::new();
        let mut remaining = MAX_BYTES;
        for message in newest_first {
            let size = message.text.len() + message.key.as_ref().map_or(0, MessageKey::len);
            if size > remaining {
                break;
            }
            remaining -= size;
            messages.push(message);
        }
        messages.reverse();
        Self {
            cursor,
            messages: messages.into_boxed_slice(),
        }
    }
}

impl Message {
    fn from_text(item: &Item, text: &str) -> Option<Self> {
        if item.origin.is_some()
            || item.sent_by_agent_id.is_some()
            || item.sent_by_agent_machine_id.is_some()
            || item.attribution.is_some()
            || item.compaction.is_some()
            || item.is_generating
            || !matches!(item.phase.as_deref(), None | Some("final"))
            || text.len() > MAX_BYTES
            || text.contains("<codevisor-event")
            || item.text_resource.as_ref().is_some_and(|resource| {
                let key = &resource.entry_key;
                let message = key.starts_with("message::")
                    || key == "imported-text"
                    || key
                        .strip_prefix("text:")
                        .is_some_and(|id| id.parse::<u64>().is_ok());
                !message || !resource.contains_text(item)
            })
        {
            return None;
        }
        let mut text = match item.role.as_str() {
            "user" => QuotedPrompt::displayed(text),
            "assistant" => find_index::rendered_text(text)?,
            _ => return None,
        };
        if text.trim().is_empty() {
            return None;
        }
        let key = MessageKey::new(item);
        let limit = MAX_MESSAGE_BYTES - key.as_ref().map_or(0, MessageKey::len);
        if text.len() > limit {
            text.truncate(text.floor_char_boundary(limit - '…'.len_utf8()));
            text.push('…');
        }
        Some(Self {
            key,
            user: item.role == "user",
            text: text.into_boxed_str(),
        })
    }
}
