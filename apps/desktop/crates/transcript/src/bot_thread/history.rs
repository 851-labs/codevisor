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
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Default)]
pub(super) struct Log {
    turns: BTreeMap<u64, Arc<Turn>>,
    has_more: bool,
}

impl Log {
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

    pub async fn refresh(&mut self, client: &Client, thread: &Details) -> Result<()> {
        let mut incoming = Self::default();
        let mut before = None;
        loop {
            let page = thread.messages(client, before).await?;
            incoming.merge(thread, page, before)?;
            let Some(cursor) = incoming.cursor() else {
                break;
            };
            if self
                .newest()
                .is_none_or(|last| cursor <= last.saturating_add(1))
            {
                break;
            }
            before = Some(cursor);
        }
        self.join(incoming);
        Ok(())
    }

    fn join(&mut self, incoming: Self) {
        if !incoming.has_more || self.oldest().is_none() {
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
            !page.has_more || !page.messages.is_empty(),
            "Missing earlier messages"
        );
        ensure!(
            page.messages.iter().all(|message| thread.accepts(message)
                && before.is_none_or(|end| message.sequence < end)),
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
            return Ok(false);
        }
        ensure!(message.sequence == last + 1, "Missing thread messages");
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
