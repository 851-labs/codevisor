use crate::{
    conversation::{Bot, Conversation, Navigation},
    sections::{Changes, Sections, position},
};
use anyhow::{Context as _, Result};
use desktop_core::{Client, segment};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Roster {
    pub conversations: Vec<Conversation>,
    pub sections: Sections,
}

#[derive(Default)]
pub(super) struct Display {
    pub selected: Option<String>,
    pub collapsed: HashSet<Uuid>,
    pub archived_expanded: bool,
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

pub(super) struct Order {
    workspace: String,
    position: String,
    revision: u64,
}

impl Roster {
    pub async fn load(client: &Client) -> Result<Self> {
        let bots: Vec<Bot> = client.get("/v1/bots").await?;
        if bots.is_empty() {
            return Ok(Self::default());
        }
        let (navigation, sections) = tokio::try_join!(
            client.get::<Navigation>("/v1/navigation"),
            Sections::load(client)
        )?;
        Ok(Self {
            conversations: navigation.conversations(bots),
            sections,
        })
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
                let expanded = !display.collapsed.contains(&section.id);
                if let Some(members) = groups.remove(&Some(section.id)) {
                    rows.extend(self.shown(members, expanded, display));
                }
            }
        }
        if !archived.is_empty() {
            rows.push(Row::Archived);
            rows.extend(self.shown(archived, display.archived_expanded, display));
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
            found = bot.id == id;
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

    pub fn placement(&self, moving: &str, anchor: &str, after: bool) -> Result<Option<Placement>> {
        if moving == anchor {
            return Ok(None);
        }
        let Some(source) = self.by_id(moving).filter(|c| !c.bot.is_archived) else {
            return Ok(None);
        };
        let destination = self.sections.membership(anchor);
        let siblings: Vec<_> = self
            .conversations
            .iter()
            .filter(|c| !c.bot.is_archived && self.sections.membership(&c.bot.id) == destination)
            .collect();
        let origin = siblings.iter().position(|c| c.bot.id == moving);
        let others: Vec<_> = siblings
            .into_iter()
            .filter(|c| c.bot.id != moving)
            .collect();
        let Some(index) = others.iter().position(|c| c.bot.id == anchor) else {
            return Ok(None);
        };
        let insert = index + usize::from(after);
        if origin == Some(insert) {
            return Ok(None);
        }
        let lower = insert.checked_sub(1).map(|i| others[i].position.as_str());
        let upper = others.get(insert).map(|c| c.position.as_str());
        let position = position::between(lower, upper, &source.bot.workspace_id)
            .context("These bots could not be reordered. Refresh and try again.")?;
        let order = Order {
            workspace: source.bot.workspace_id.clone(),
            position,
            revision: source.revision,
        };
        Ok(Some(Placement {
            changes: self.sections.move_bot(moving, destination),
            order: Some(order),
        }))
    }
}

impl Display {
    pub fn selected(&self, bot: &Bot) -> bool {
        self.selected
            .as_deref()
            .is_some_and(|id| id.eq_ignore_ascii_case(&bot.session_id))
    }

    pub fn toggle(&mut self, row: Row) {
        match row {
            Row::Archived => self.archived_expanded = !self.archived_expanded,
            Row::Section(id) => {
                if !self.collapsed.remove(&id) {
                    self.collapsed.insert(id);
                }
            }
            Row::Bot(_) => {}
        }
    }
}

impl Order {
    pub fn body(&self) -> serde_json::Value {
        json!({"sidebarOrder":{"position": self.position, "expectedRevision": self.revision}})
    }

    pub async fn save(self, client: &Client) -> Result<()> {
        let path = format!("/v1/workspaces/{}", segment(&self.workspace));
        client
            .patch::<serde_json::Value>(&path, &self.body())
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
