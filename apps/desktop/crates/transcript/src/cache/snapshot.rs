use super::reading::MessageKey;
use crate::{
    QuotedPrompt,
    api::{Item, Page},
    bot_history::Log,
    find_index,
};
use std::ops::Range;

pub(super) const MAX_MESSAGES: usize = 32;
pub(super) const MAX_BYTES: usize = 64 * 1024;
pub(super) const MAX_MESSAGE_BYTES: usize = 8192;
const MAX_LINKS: usize = 16;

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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<Link>,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct Link {
    pub label: Range<usize>,
    pub target: usize,
    pub passage: Option<Range<usize>>,
}

impl Snapshot {
    pub fn is_empty(&self) -> bool {
        self.messages.is_empty()
    }

    pub fn is_valid(&self) -> bool {
        let mut remaining = MAX_BYTES;
        self.messages.len() <= MAX_MESSAGES
            && self.messages.iter().enumerate().all(|(index, m)| {
                let key = m.key.as_ref().map_or(0, MessageKey::len);
                let size = m.size();
                if key > 256
                    || size > remaining
                    || size > MAX_MESSAGE_BYTES
                    || m.text.trim().is_empty()
                    || m.text.contains("<codevisor-event")
                    || !m.valid_links(&self.messages[..index])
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
            .filter_map(|item| Some((item, Message::from_text(item, &item.text)?)));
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
                Some((&turn.item, Message::from_text(&turn.item, text)?))
            });
        Self::newest(cursor, messages)
    }

    fn newest<'a>(cursor: u64, newest_first: impl Iterator<Item = (&'a Item, Message)>) -> Self {
        let mut messages = Vec::new();
        let mut remaining = MAX_BYTES;
        for (item, message) in newest_first {
            let size = message.size();
            if size > remaining {
                break;
            }
            remaining -= size;
            messages.push((item, message));
        }
        messages.reverse();
        for index in (1..messages.len()).rev() {
            let (earlier, later) = messages.split_at_mut(index);
            let (item, message) = &mut later[0];
            message.link(item, earlier, &mut remaining);
        }
        Self {
            cursor,
            messages: messages.into_iter().map(|(_, message)| message).collect(),
        }
    }
}

impl Message {
    fn size(&self) -> usize {
        self.text
            .len()
            .saturating_add(self.key.as_ref().map_or(0, MessageKey::len))
            .saturating_add(std::mem::size_of_val(self.links.as_slice()))
    }

    fn valid_links(&self, earlier: &[Self]) -> bool {
        if self.links.len() > MAX_LINKS || (!self.user && !self.links.is_empty()) {
            return false;
        }
        let mut end = 0;
        self.links.iter().all(|link| {
            if link.label.start < end {
                return false;
            }
            end = link.label.end;
            self.text
                .get(link.label.clone())
                .is_some_and(|text| text.starts_with('“') && text.ends_with('”'))
                && earlier.get(link.target).is_some_and(|target| {
                    target.key.is_some()
                        && link.passage.as_ref().is_none_or(|range| {
                            target
                                .text
                                .get(range.clone())
                                .is_some_and(|text| !text.trim().is_empty())
                        })
                })
        })
    }

    fn link(&mut self, item: &Item, earlier: &[(&Item, Self)], remaining: &mut usize) {
        if !self.user || !item.text.contains("<codevisor-quote ") {
            return;
        }
        let bytes = std::mem::size_of::<Link>();
        let count = MAX_LINKS.min((*remaining).min(MAX_MESSAGE_BYTES - self.size()) / bytes);
        if count == 0 {
            return;
        }
        for (label, quote) in crate::quote::Quote::displayed_links(&item.text) {
            if !self
                .text
                .get(label.clone())
                .is_some_and(|text| text.ends_with('”'))
            {
                break;
            }
            let mut targets = earlier.iter().enumerate().filter(|(_, (candidate, _))| {
                candidate.session_id.eq_ignore_ascii_case(&item.session_id)
                    && quote.targets(candidate)
            });
            let Some((target, (_, message))) = targets.next() else {
                continue;
            };
            if targets.next().is_some() || message.key.is_none() {
                continue;
            }
            self.links.push(Link {
                label,
                target,
                passage: quote.passage(&message.text),
            });
            *remaining -= bytes;
            if self.links.len() == count {
                break;
            }
        }
    }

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
            links: Vec::new(),
        })
    }
}

#[cfg(test)]
mod tests;
