use super::reading::MessageKey;
use crate::{
    QuotedPrompt,
    api::{Item, Page},
    find_index,
};

pub(super) const MAX_MESSAGES: usize = 32;
pub(super) const MAX_BYTES: usize = 64 * 1024;
pub(super) const MAX_MESSAGE_BYTES: usize = 8192;

pub(crate) struct Snapshot {
    pub(super) cursor: u64,
    pub messages: Box<[Message]>,
}

pub(crate) struct Message {
    pub(super) key: Option<MessageKey>,
    pub user: bool,
    pub text: Box<str>,
}

impl Snapshot {
    pub(crate) fn capture(page: &Page) -> Self {
        let mut messages = Vec::new();
        let mut remaining = MAX_BYTES;
        if !page.has_newer {
            for item in page.items.iter().rev().take(MAX_MESSAGES) {
                let Some(message) = Message::from_item(item) else {
                    continue;
                };
                let size = message.text.len() + message.key.as_ref().map_or(0, MessageKey::len);
                if size > remaining {
                    break;
                }
                remaining -= size;
                messages.push(message);
            }
        }
        messages.reverse();
        Self {
            cursor: page.event_cursor,
            messages: messages.into_boxed_slice(),
        }
    }
}

impl Message {
    fn from_item(item: &Item) -> Option<Self> {
        if item.origin.is_some()
            || item.sent_by_agent_id.is_some()
            || item.sent_by_agent_machine_id.is_some()
            || item.attribution.is_some()
            || item.compaction.is_some()
            || item.is_generating
            || !matches!(item.phase.as_deref(), None | Some("final"))
            || item.text.len() > MAX_BYTES
            || item.text.contains("<codevisor-event")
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
            "user" => QuotedPrompt::displayed(&item.text),
            "assistant" => find_index::rendered_text(&item.text)?,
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
