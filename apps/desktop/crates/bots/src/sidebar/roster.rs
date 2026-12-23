mod placement;

use super::profile::Preferences;
use crate::{
    conversation::{Bot, Conversation, Navigation},
    sections::{Changes, Namespace, Order, Sections},
};
use anyhow::Result;
use desktop_core::Client;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Roster {
    pub conversations: Vec<Conversation>,
    pub sections: Sections,
}

pub(super) struct Snapshot {
    conversations: Vec<Conversation>,
    sections: Result<Sections>,
}

#[derive(Default)]
pub(super) struct Display {
    pub selected: Option<String>,
    pub preferences: Preferences,
    navigated: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Row {
    Bot(usize),
    Section(Uuid),
    Archived,
}

pub(super) struct Placement {
    pub changes: Changes,
    pub order: Option<Order>,
}

impl Roster {
    pub async fn load(client: &Client) -> Result<Snapshot> {
        let (conversations, sections) = tokio::join!(
            Self::load_conversations(client),
            Sections::load(client, Namespace::Bots)
        );
        Ok(Snapshot {
            conversations: conversations?,
            sections,
        })
    }

    async fn load_conversations(client: &Client) -> Result<Vec<Conversation>> {
        let bots = client.get::<Vec<Bot>>("/v1/bots").await?;
        if bots.is_empty() {
            return Ok(Vec::new());
        }
        let navigation: Navigation = client.get("/v1/navigation").await?;
        Ok(navigation.conversations(bots))
    }

    /// Section sync can fail independently of navigation. Keep the previous
    /// membership and clock until a fresh document is available.
    pub fn apply(&mut self, snapshot: Snapshot) -> Result<()> {
        self.conversations = snapshot.conversations;
        self.sections = snapshot.sections?;
        Ok(())
    }

    pub fn rows(&self, display: &Display) -> Vec<Row> {
        let mut groups = HashMap::<Option<Uuid>, Vec<Row>>::new();
        let mut archived = Vec::new();
        let mut rows = Vec::new();
        for (index, conversation) in self.conversations.iter().enumerate() {
            let bot = &conversation.bot;
            if bot.is_archived {
                archived.push(Row::Bot(index));
            } else {
                groups
                    .entry(self.sections.membership(&bot.id))
                    .or_default()
                    .push(Row::Bot(index));
            }
        }

        if !groups.is_empty() {
            rows.extend(groups.remove(&None).unwrap_or_default());
            for section in &self.sections.items {
                rows.push(Row::Section(section.id));
                let expanded = !display.preferences.collapsed.contains(&section.id);
                if let Some(members) = groups.remove(&Some(section.id)) {
                    rows.extend(self.shown(members, expanded, display));
                }
            }
        }
        if !archived.is_empty() {
            rows.push(Row::Archived);
            rows.extend(self.shown(archived, display.preferences.archived_expanded, display));
        }
        rows
    }

    fn shown(&self, mut members: Vec<Row>, expanded: bool, display: &Display) -> Vec<Row> {
        if !expanded {
            members.retain(|&row| self.bot(row).is_some_and(|bot| display.selected(bot)));
        }
        members
    }

    pub fn bot(&self, row: Row) -> Option<&Bot> {
        let Row::Bot(index) = row else { return None };
        Some(&self.conversations.get(index)?.bot)
    }

    pub fn by_id(&self, id: &str) -> Option<&Conversation> {
        self.conversations
            .iter()
            .find(|c| c.bot.id.eq_ignore_ascii_case(id))
    }

    pub fn active(&self) -> impl Iterator<Item = &Bot> {
        self.conversations
            .iter()
            .map(|c| &c.bot)
            .filter(|b| !b.is_archived)
    }

    pub fn by_session(&self, id: &str) -> Option<&Bot> {
        self.conversations
            .iter()
            .map(|c| &c.bot)
            .find(|bot| bot.session_id.eq_ignore_ascii_case(id))
    }

    pub fn step(&self, rows: &[Row], display: &Display, offset: isize) -> Option<String> {
        let bots: Vec<_> = rows.iter().filter_map(|&row| self.bot(row)).collect();
        if offset == 0 || bots.is_empty() {
            return None;
        }
        let current = bots.iter().position(|bot| display.selected(bot));
        let next = match current {
            None if offset < 0 => bots.len() - 1,
            None => 0,
            Some(i) => ((i as i128 + offset as i128).rem_euclid(bots.len() as i128)) as usize,
        };
        (Some(next) != current).then(|| bots[next].session_id.clone())
    }

    pub fn replacement(&self, rows: &[Row], id: &str) -> Option<String> {
        let mut previous = None;
        let mut found = false;
        for bot in rows
            .iter()
            .filter_map(|&row| self.bot(row))
            .filter(|bot| !bot.is_archived)
        {
            if found {
                return Some(bot.session_id.clone());
            }
            found = bot.id.eq_ignore_ascii_case(id);
            if !found {
                previous = Some(bot);
            }
        }
        if found {
            previous.map(|bot| bot.session_id.clone())
        } else {
            None
        }
    }

    pub fn move_bot(&self, id: &str, section: Option<Uuid>) -> Option<Changes> {
        let active = self.by_id(id).filter(|c| !c.bot.is_archived)?;
        let changes = self.sections.move_member(&active.bot.id, section);
        (!changes.is_empty()).then_some(changes)
    }
}

impl Display {
    pub fn select(&mut self, session: Option<String>) -> bool {
        if self.selected == session {
            return false;
        }
        self.selected = session;
        self.navigated = true;
        true
    }

    pub fn restore(&mut self, preferences: Preferences, roster: &Roster) -> Option<String> {
        self.preferences = preferences;
        if self.navigated {
            return None;
        }
        let remembered = self
            .preferences
            .last_bot_id
            .as_deref()
            .and_then(|id| roster.by_id(id))
            .filter(|c| !c.bot.is_archived);
        let bot = remembered
            .map(|conversation| &conversation.bot)
            .or_else(|| roster.active().next())?;
        self.selected = Some(bot.session_id.clone());
        self.selected.clone()
    }

    pub fn prune(&mut self, sections: &Sections) -> bool {
        let collapsed = &mut self.preferences.collapsed;
        let count = collapsed.len();
        collapsed.retain(|id| sections.get(*id).is_some());
        count != collapsed.len()
    }

    pub fn remember(&mut self, roster: &Roster) -> bool {
        let Some(bot) = self
            .selected
            .as_deref()
            .and_then(|session| roster.by_session(session))
        else {
            return false;
        };
        let prefs = &mut self.preferences;
        if prefs.last_bot_id.as_ref() == Some(&bot.id) {
            return false;
        }
        prefs.last_bot_id = Some(bot.id.clone());
        true
    }

    pub fn selected(&self, bot: &Bot) -> bool {
        self.selected
            .as_deref()
            .is_some_and(|id| id.eq_ignore_ascii_case(&bot.session_id))
    }

    pub fn toggle(&mut self, row: Row) {
        match row {
            Row::Archived => {
                self.preferences.archived_expanded = !self.preferences.archived_expanded
            }
            Row::Section(id) => {
                if !self.preferences.collapsed.remove(&id) {
                    self.preferences.collapsed.insert(id);
                }
            }
            Row::Bot(_) => {}
        }
    }
}

#[cfg(test)]
mod tests;
