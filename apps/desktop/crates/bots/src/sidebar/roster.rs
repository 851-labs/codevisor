mod placement;

use super::profile::Preferences;
use crate::{
    conversation::{AgentActivity, Bot, Conversation, Motion, Snapshot, qualified, valid_id},
    sections::{Changes, Order, Sections},
};
use anyhow::Result;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Roster {
    pub conversations: Vec<Conversation>,
    pub sections: Sections,
    activity: HashMap<String, AgentActivity>,
}

#[derive(Default)]
pub(super) struct Display {
    pub selected: Option<String>,
    pub home: String,
    pub preferences: Preferences,
    pub window_selection: bool,
    navigated: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Row {
    Bot(usize),
    Saved(usize, usize),
    Section(Uuid),
    Archived,
}

pub(super) struct Placement {
    pub changes: Changes,
    pub order: Option<Order>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum BotDrop {
    Header(Uuid),
    Insert { anchor: usize, after: bool },
}

impl Roster {
    pub fn replace(&mut self, machine: &str, snapshot: Snapshot) {
        self.remove(machine);
        if let Some(agents) = snapshot.agents {
            self.activity.insert(machine.to_owned(), agents);
        }
        self.conversations.extend(snapshot.conversations);
        self.sort();
    }

    pub fn remove(&mut self, machine: &str) {
        self.activity.remove(machine);
        self.conversations.retain(|c| c.bot.server_id != machine);
    }

    pub fn needs_activity(&self, machine: &str) -> bool {
        !self.conversations.is_empty() && !self.activity.contains_key(machine)
    }

    pub fn motion(&self, conversation: &Conversation, open: bool) -> Motion {
        conversation.motion(open, self.activity.values())
    }

    pub fn sort(&mut self) {
        self.conversations.sort_by(Conversation::compare);
    }

    pub fn update_sections(&mut self, sections: Result<Sections>) -> Result<()> {
        self.sections = sections?;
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
        self.conversations.iter().find(|c| c.bot.matches(id))
    }

    pub fn project_bot(&self, machine: &str, project: &str) -> Option<&Bot> {
        if machine.trim().is_empty() || project.trim().is_empty() {
            return None;
        }
        let mut matches = self
            .conversations
            .iter()
            .map(|entry| &entry.bot)
            .filter(|bot| bot.server_id == machine && bot.project_id.eq_ignore_ascii_case(project));
        let owner = matches.next()?;
        matches.next().is_none().then_some(owner)
    }

    pub fn active(&self) -> impl Iterator<Item = &Bot> {
        self.conversations
            .iter()
            .map(|c| &c.bot)
            .filter(|b| !b.is_archived)
    }

    pub fn selected_home(
        &self,
        display: &Display,
        workspace: &desktop_core::navigation::Workspace,
    ) -> Option<&Bot> {
        let bot = self.by_session(display.selected.as_deref()?)?;
        (!bot.is_archived
            && !workspace.is_archived
            && bot.server_id == workspace.server_id
            && bot.workspace_id.eq_ignore_ascii_case(&workspace.id)
            && bot
                .session_id
                .eq_ignore_ascii_case(workspace.main_session_id.as_deref()?)
            && (bot.project_id.is_empty()
                || bot.project_id.eq_ignore_ascii_case(&workspace.project_id)))
        .then_some(bot)
    }

    pub fn by_session(&self, id: &str) -> Option<&Bot> {
        self.conversations
            .iter()
            .map(|c| &c.bot)
            .find(|bot| bot.owns(id))
    }

    pub fn resolve_session(&self, machine: Option<&str>, id: &str) -> Option<&Bot> {
        if !valid_id(id) || machine.is_some_and(|server| !valid_id(server)) {
            return None;
        }
        if let Some(machine) = machine {
            return self.by_session(&qualified(machine, id));
        }
        let mut matches = self
            .conversations
            .iter()
            .map(|c| &c.bot)
            .filter(|bot| bot.session_id.eq_ignore_ascii_case(id));
        let bot = matches.next()?;
        matches.next().is_none().then_some(bot)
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
        (Some(next) != current).then(|| bots[next].session_key())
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
                return Some(bot.session_key());
            }
            found = bot.matches(id);
            if !found {
                previous = Some(bot);
            }
        }
        if found {
            previous.map(Bot::session_key)
        } else {
            None
        }
    }

    pub fn ambiguous_member(&self, bot: &Bot) -> bool {
        self.conversations
            .iter()
            .any(|c| c.bot.server_id != bot.server_id && c.bot.id.eq_ignore_ascii_case(&bot.id))
    }

    pub fn move_bot(&self, id: &str, section: Option<Uuid>) -> Option<Changes> {
        let active = self.by_id(id).filter(|c| !c.bot.is_archived)?;
        if self.ambiguous_member(&active.bot) {
            return None;
        }
        let changes = self.sections.move_member(&active.bot.id, section);
        (!changes.is_empty()).then_some(changes)
    }
}

impl Display {
    pub fn new(home: &str) -> Self {
        Self {
            home: home.to_owned(),
            ..Self::default()
        }
    }

    pub fn reset_home(&mut self, home: &str) {
        *self = Self {
            window_selection: self.window_selection,
            ..Self::new(home)
        };
    }

    pub fn begin_mode(&mut self) {
        if self.window_selection {
            return;
        }
        self.selected = None;
        self.navigated = false;
    }

    pub fn clear_selection(&mut self) {
        self.selected = None;
        self.navigated = true;
    }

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
        if self.window_selection || self.navigated {
            return None;
        }
        let bot = self.saved_bot(roster).or_else(|| roster.active().next())?;
        self.selected = Some(bot.session_key());
        self.selected.clone()
    }

    pub fn saved_bot<'a>(&self, roster: &'a Roster) -> Option<&'a Bot> {
        let id = self.preferences.last_bot_id.as_deref()?;
        let conversation = if id.contains('|') {
            roster.by_id(id)
        } else {
            roster.by_id(&qualified(&self.home, id))
        }?;
        (!conversation.bot.is_archived).then_some(&conversation.bot)
    }

    pub fn prune(&mut self, sections: &Sections) -> bool {
        let collapsed = &mut self.preferences.collapsed;
        let count = collapsed.len();
        collapsed.retain(|id| sections.get(*id).is_some());
        count != collapsed.len()
    }

    pub fn remember(&mut self, roster: &Roster) -> bool {
        if self.window_selection {
            return false;
        }
        let Some(bot) = self
            .selected
            .as_deref()
            .and_then(|session| roster.by_session(session))
        else {
            return false;
        };
        let prefs = &mut self.preferences;
        let key = if bot.server_id == self.home {
            bot.id.clone()
        } else {
            bot.key()
        };
        if prefs.last_bot_id.as_ref() == Some(&key) {
            return false;
        }
        prefs.last_bot_id = Some(key);
        true
    }

    pub fn should_replace(&self, bot: &Bot) -> bool {
        bot.is_archived && self.selected(bot)
    }

    pub fn selected(&self, bot: &Bot) -> bool {
        self.selected.as_deref().is_some_and(|id| bot.owns(id))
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
            Row::Bot(_) | Row::Saved(..) => {}
        }
    }
}

#[cfg(test)]
pub(super) mod tests;
