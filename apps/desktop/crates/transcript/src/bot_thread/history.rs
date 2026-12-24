#[cfg(test)]
mod tests;

use super::contract::{Details, Message, Messages};
use crate::{
    api::Item,
    bot_history::Author,
    model::{History, Turn},
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Default)]
pub(super) struct Log {
    turns: BTreeMap<u64, Arc<Turn>>,
    has_more: bool,
}

impl Log {
    pub(super) fn retained(turns: BTreeMap<u64, Arc<Turn>>, original: &History) -> Self {
        Self {
            has_more: original.before.is_some() || turns.len() < original.turns.len(),
            turns,
        }
    }

    pub(super) fn len(&self) -> usize {
        self.turns.len()
    }

    pub fn history(&self) -> History {
        History {
            turns: self.turns.values().cloned().collect(),
            before: self.cursor().map(|sequence| sequence.to_string()),
            retry_blocked: true,
            ..History::default()
        }
    }

    pub fn cursor(&self) -> Option<u64> {
        self.oldest().filter(|_| self.has_more)
    }

    fn oldest(&self) -> Option<u64> {
        self.turns.keys().next().copied()
    }

    fn newest(&self) -> Option<u64> {
        self.turns.keys().next_back().copied()
    }

    fn needs_earlier(&self, incoming: &Self) -> Option<u64> {
        let cursor = incoming.cursor()?;
        self.newest().filter(|last| cursor > *last).map(|_| cursor)
    }

    pub async fn refresh(&mut self, client: &Client, thread: &Details) -> Result<()> {
        let mut incoming = Self::default();
        let mut before = None;
        loop {
            let page = thread.messages(client, before).await?;
            incoming.merge(thread, page, before)?;
            let Some(cursor) = self.needs_earlier(&incoming) else {
                break;
            };
            before = Some(cursor);
        }
        self.join(incoming);
        Ok(())
    }

    fn join(&mut self, incoming: Self) {
        let continuous = self.newest().is_some_and(|sequence| {
            self.turns
                .get(&sequence)
                .zip(incoming.turns.get(&sequence))
                .is_some_and(|(old, current)| old.item.id == current.item.id)
        });
        if !incoming.has_more || !continuous {
            *self = incoming;
            return;
        }
        if incoming.oldest() < self.oldest() {
            self.has_more = incoming.has_more;
        }
        self.turns.extend(incoming.turns);
    }

    pub fn merge(&mut self, thread: &Details, page: Messages, before: Option<u64>) -> Result<()> {
        ensure!(self.cursor() == before, "Thread page changed");
        ensure!(
            !page.messages.is_empty() || before.is_none() && !page.has_more,
            "Missing earlier messages"
        );
        let mut ids = HashSet::new();
        ensure!(
            page.messages
                .iter()
                .all(|message| thread.accepts(message) && ids.insert(message.id.as_str()))
                && page
                    .messages
                    .windows(2)
                    .all(|pair| pair[0].sequence.checked_add(1) == Some(pair[1].sequence))
                && before.is_none_or(|cursor| page
                    .messages
                    .last()
                    .and_then(|message| message.sequence.checked_add(1))
                    == Some(cursor))
                && !self
                    .turns
                    .values()
                    .any(|turn| ids.contains(turn.item.id.as_str())),
            "Invalid thread page"
        );
        for message in page.messages {
            self.insert(thread, message);
        }
        self.has_more = page.has_more;
        Ok(())
    }

    pub fn posted(&mut self, thread: &Details, message: Message) -> Result<bool> {
        ensure!(thread.accepts(&message), "Unexpected thread message");
        let last = self.newest().unwrap_or(0);
        if message.sequence <= last {
            ensure!(
                self.turns
                    .get(&message.sequence)
                    .is_none_or(|turn| turn.item.id == message.id),
                "Thread sequence changed"
            );
            return Ok(false);
        }
        ensure!(message.sequence == last + 1, "Missing thread messages");
        ensure!(
            !self.turns.values().any(|turn| turn.item.id == message.id),
            "Thread message repeated"
        );
        self.insert(thread, message);
        Ok(true)
    }

    fn insert(&mut self, thread: &Details, message: Message) {
        let sequence = message.sequence;
        let user = message.from.voice();
        let author = (!thread.peer.voice()).then(|| Author {
            id: message.from.bot_id.unwrap_or(message.from.agent_id),
            name: message.from.name,
            harness_id: message.from.harness_id,
        });
        let item = Item {
            id: message.id,
            session_id: thread.bot.session_id.clone(),
            sequence,
            role: if user { "user" } else { "assistant" }.into(),
            text: message.text,
            started_at: Some(message.created_at),
            ..Item::default()
        };
        self.turns
            .insert(sequence, Arc::new(Turn::bot_message(item, author)));
    }
}
