use crate::{
    Attachment, TranscriptPane,
    api::Item,
    model::{History, Turn},
};
use gpui::{Context, EventEmitter};
use std::{collections::HashSet, sync::Arc};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BotAction {
    Retry(String),
    SendNow(String),
    Discard(String),
    CancelWaiting(String),
}

impl EventEmitter<BotAction> for TranscriptPane {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BotDelivery {
    Sending,
    WaitingForUpdate,
    AwaitingStep,
    Failed(String),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BotPending {
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
    pub sent_at: Option<std::time::SystemTime>,
    pub after_sequence: Option<u64>,
    pub delivery: Option<BotDelivery>,
}

#[derive(Default)]
pub(super) struct Outbox {
    entries: Vec<BotPending>,
    turns: Vec<Arc<Turn>>,
}

impl TranscriptPane {
    pub fn has_bot_message(&self, id: &str) -> bool {
        self.conversation.as_ref().is_some_and(|conversation| {
            conversation
                .log
                .messages
                .turns
                .iter()
                .rev()
                .any(|turn| turn.item.role == "user" && turn.item.id.eq_ignore_ascii_case(id))
        })
    }

    pub fn latest_bot_sequence(&self) -> Option<u64> {
        self.conversation.as_ref()?.log.latest()
    }

    pub fn sync_bot_outbox(&mut self, entries: Vec<BotPending>, cx: &mut Context<Self>) {
        if let Some(conversation) = &mut self.conversation
            && self.host.is_some()
            && conversation.outbox.sync(&self.session_id, entries)
        {
            self.project(cx);
        }
    }
}

impl Outbox {
    pub(super) fn sync(&mut self, session: &str, entries: Vec<BotPending>) -> bool {
        if self.entries == entries {
            return false;
        }
        self.turns = entries.iter().map(|entry| entry.turn(session)).collect();
        self.entries = entries;
        true
    }

    pub(super) fn merge(&self, delivered: &History) -> Option<History> {
        if self.entries.is_empty() {
            return None;
        }
        let mut seen: HashSet<_> = delivered
            .turns
            .iter()
            .map(|turn| turn.item.id.as_str())
            .collect();
        let mut pending = Vec::new();
        for (entry, turn) in self.entries.iter().zip(&self.turns) {
            if entry.id.trim().is_empty() || !seen.insert(turn.item.id.as_str()) {
                continue;
            }
            let slot = entry
                .after_sequence
                .map_or(delivered.turns.len(), |anchor| {
                    delivered
                        .turns
                        .partition_point(|turn| turn.item.sequence <= anchor)
                });
            pending.push((slot, turn));
        }
        pending.sort_by_key(|(slot, _)| *slot);
        let mut turns = Vec::with_capacity(delivered.turns.len() + pending.len());
        let mut start = 0;
        for (slot, turn) in pending {
            turns.extend_from_slice(&delivered.turns[start..slot]);
            turns.push(turn.clone());
            start = slot;
        }
        turns.extend_from_slice(&delivered.turns[start..]);
        Some(History {
            turns,
            before: delivered.before.clone(),
            ..History::default()
        })
    }
}

impl BotPending {
    fn turn(&self, session: &str) -> Arc<Turn> {
        let item = Item {
            id: self.id.to_ascii_lowercase(),
            message_id: Some(self.id.clone()),
            role: "user".into(),
            session_id: session.into(),
            text: self.text.clone(),
            attachments: self.attachments.clone(),
            started_at: self
                .sent_at
                .map(|time| chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339()),
            ..Item::default()
        };
        let mut turn = Turn::bot_message(item, None);
        if let Some(bubble) = &mut turn.bubble {
            bubble.local = true;
            bubble.delivery = self.delivery.clone();
        }
        Arc::new(turn)
    }
}
