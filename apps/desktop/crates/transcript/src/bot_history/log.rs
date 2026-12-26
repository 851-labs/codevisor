use crate::{
    api::{Attachment, Item},
    model::{History, Turn},
};
use anyhow::{Result, ensure};
use serde::Deserialize;
use std::{collections::HashSet, sync::Arc};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    messages: Vec<Message>,
    has_more: bool,
    working: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    id: String,
    session_id: String,
    sequence: u64,
    sender: Sender,
    text: String,
    attachments: Option<Vec<Attachment>>,
    created_at: String,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Sender {
    User,
    Bot,
    Notice,
}

#[derive(Default, Clone)]
pub(crate) struct Log {
    pub messages: History,
    pub working: bool,
    pub writing: bool,
}

impl Log {
    pub fn latest(&self) -> Option<u64> {
        self.messages.turns.last().map(|turn| turn.item.sequence)
    }

    pub fn newest(&mut self, session: &str, mut page: Page) -> Result<()> {
        page.validate(session, None)?;
        let first = page.messages.first().map(|message| message.sequence);
        let gap = first
            .zip(self.latest())
            .is_some_and(|(first, last)| first > last.saturating_add(1));
        let replace = !page.has_more || gap || self.messages.turns.is_empty();
        self.working = page.working;
        self.writing = false;
        self.merge(page, replace);
        Ok(())
    }

    pub fn older(&mut self, session: &str, cursor: &str, mut page: Page) -> Result<bool> {
        if self.messages.before.as_deref() != Some(cursor) {
            return Ok(false);
        }
        page.validate(session, Some(cursor.parse()?))?;
        let seen: HashSet<_> = self
            .messages
            .turns
            .iter()
            .map(|turn| turn.item.id.as_str())
            .collect();
        page.messages
            .retain(|message| !seen.contains(message.id.as_str()));
        ensure!(
            !page.has_more || !page.messages.is_empty(),
            "Missing earlier messages"
        );
        self.messages.before = page.cursor();
        let mut turns: Vec<_> = page.messages.into_iter().map(Message::turn).collect();
        turns.append(&mut self.messages.turns);
        self.messages.turns = turns;
        Ok(true)
    }

    pub fn posted(&mut self, session: &str, mut message: Message) -> Result<bool> {
        message.validate(session)?;
        let sequence = message.sequence;
        ensure!(
            sequence <= self.latest().unwrap_or(0).saturating_add(1),
            "Missing bot messages"
        );
        let turns = &mut self.messages.turns;
        if turns
            .first()
            .is_some_and(|first| sequence < first.item.sequence)
            && self.messages.before.is_some()
        {
            return Ok(false);
        }
        if let Ok(index) = turns.binary_search_by_key(&sequence, |turn| turn.item.sequence) {
            ensure!(turns[index].item.id == message.id, "Bot sequence changed");
            if message.matches(&turns[index]) {
                return Ok(false);
            }
            turns[index] = message.turn();
            return Ok(true);
        }
        turns.retain(|turn| turn.item.id != message.id);
        let index = turns.partition_point(|turn| turn.item.sequence < sequence);
        turns.insert(index, message.turn());
        self.update_cursor();
        Ok(true)
    }

    fn merge(&mut self, page: Page, replace: bool) {
        if replace
            || page.messages.first().is_some_and(|message| {
                self.messages
                    .turns
                    .first()
                    .is_some_and(|first| message.sequence < first.item.sequence)
            })
        {
            self.messages.before = page.cursor();
        }
        let old = &mut self.messages.turns;
        let mut newest = Vec::with_capacity(page.messages.len());
        for message in page.messages {
            let previous = old
                .binary_search_by_key(&message.sequence, |turn| turn.item.sequence)
                .ok()
                .map(|index| &old[index])
                .filter(|turn| message.matches(turn));
            newest.push(previous.cloned().unwrap_or_else(|| message.turn()));
        }
        if replace {
            *old = newest;
        } else if let Some(first) = newest.first() {
            let ids: HashSet<_> = newest.iter().map(|turn| &turn.item.id).collect();
            old.retain(|turn| {
                turn.item.sequence < first.item.sequence && !ids.contains(&turn.item.id)
            });
            old.extend(newest);
        }
        self.update_cursor();
    }

    fn update_cursor(&mut self) {
        if self.messages.before.is_some() {
            self.messages.before = self
                .messages
                .turns
                .first()
                .map(|turn| turn.item.sequence.to_string());
        }
    }
}

impl Page {
    fn validate(&mut self, session: &str, before: Option<u64>) -> Result<()> {
        ensure!(
            !self.has_more || !self.messages.is_empty(),
            "Empty bot page"
        );
        self.messages.sort_by_key(|message| message.sequence);
        let mut ids = HashSet::new();
        let mut previous = None;
        for message in &mut self.messages {
            message.validate(session)?;
            ensure!(
                before.is_none_or(|end| message.sequence < end)
                    && previous != Some(message.sequence)
                    && ids.insert(&message.id),
                "Invalid bot page"
            );
            previous = Some(message.sequence);
        }
        Ok(())
    }

    fn cursor(&self) -> Option<String> {
        self.messages
            .first()
            .filter(|_| self.has_more)
            .map(|message| message.sequence.to_string())
    }
}

impl Message {
    fn validate(&mut self, session: &str) -> Result<()> {
        ensure!(
            !session.is_empty() && self.session_id.eq_ignore_ascii_case(session),
            crate::api::SessionMismatch
        );
        ensure!(
            !self.id.trim().is_empty() && self.sequence > 0,
            "Invalid bot message"
        );
        self.id.make_ascii_lowercase();
        Ok(())
    }

    fn role(&self) -> &'static str {
        match self.sender {
            Sender::User => "user",
            Sender::Bot => "assistant",
            Sender::Notice => "notice",
        }
    }

    fn matches(&self, turn: &Turn) -> bool {
        let item = &turn.item;
        let text = turn
            .response()
            .map_or(item.text.as_str(), |(_, message)| &message.text);
        self.id == item.id
            && self.role() == item.role
            && self.text == text
            && item.started_at.as_ref() == Some(&self.created_at)
            && self.attachments.as_deref().unwrap_or_default() == item.attachments
    }

    fn turn(self) -> Arc<Turn> {
        let item = Item {
            role: self.role().into(),
            message_id: Some(self.id.clone()),
            id: self.id,
            sequence: self.sequence,
            session_id: self.session_id,
            text: self.text,
            attachments: self.attachments.unwrap_or_default(),
            started_at: Some(self.created_at),
            ..Item::default()
        };
        Arc::new(Turn::bot_message(item, None))
    }
}
