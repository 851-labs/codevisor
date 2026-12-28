use super::{BotDrop, Order, Placement, Roster, Row};
use crate::{conversation::Bot, sections::position};
use anyhow::{Context as _, Result};
use uuid::Uuid;

impl Roster {
    pub fn placement(
        &self,
        rows: &[Row],
        moving: &str,
        target: BotDrop,
    ) -> Result<Option<Placement>> {
        let Some(source) = self.by_id(moving).filter(|c| !c.bot.is_archived) else {
            return Ok(None);
        };
        let bot = &source.bot;
        if self.ambiguous_member(bot) {
            return Ok(None);
        }
        let (anchor, after) = match target {
            BotDrop::Header(id) => {
                if !rows.contains(&Row::Section(id)) {
                    return Ok(None);
                }
                return Ok(self.move_bot(moving, Some(id)).map(|changes| Placement {
                    changes,
                    order: None,
                }));
            }
            BotDrop::Insert { anchor, after } => (anchor, after),
        };
        match rows.get(anchor).copied() {
            Some(Row::Section(id)) if self.sections.get(id).is_some() => {}
            Some(row)
                if self
                    .bot(row)
                    .is_some_and(|b| !b.is_archived && !b.matches(moving)) => {}
            _ => return Ok(None),
        }

        let boundary = anchor + usize::from(after);
        let above = rows[..boundary]
            .iter()
            .rev()
            .find(|&&row| self.bot(row).is_none_or(|b| !b.matches(moving)));
        let (section, previous) = match above {
            None => (None, None),
            Some(Row::Section(id)) if self.sections.get(*id).is_some() => (Some(*id), None),
            Some(row) => {
                let Some(previous) = self.bot(*row).filter(|b| !b.is_archived) else {
                    return Ok(None);
                };
                (self.sections.membership(&previous.id), Some(previous))
            }
        };
        self.insert(bot, source.revision, section, previous)
    }

    fn insert(
        &self,
        bot: &Bot,
        revision: u64,
        section: Option<Uuid>,
        previous: Option<&Bot>,
    ) -> Result<Option<Placement>> {
        let mut siblings: Vec<_> = self
            .conversations
            .iter()
            .filter(|c| !c.bot.is_archived && self.sections.membership(&c.bot.id) == section)
            .collect();
        let origin = siblings
            .iter()
            .position(|c| c.bot.server_id == bot.server_id && c.bot.id == bot.id);
        if let Some(index) = origin {
            siblings.remove(index);
        }
        let insert = match previous {
            None => 0,
            Some(p) => {
                let Some(index) = siblings
                    .iter()
                    .position(|c| c.bot.server_id == p.server_id && c.bot.id == p.id)
                else {
                    return Ok(None);
                };
                index + 1
            }
        };
        if origin == Some(insert) {
            return Ok(None);
        }
        let changes = self.sections.move_member(&bot.id, section);
        if siblings.is_empty() {
            return Ok(Some(Placement {
                changes,
                order: None,
            }));
        }
        let lower = insert.checked_sub(1).map(|i| siblings[i].position.as_str());
        let upper = siblings.get(insert).map(|c| c.position.as_str());
        let position = position::between(lower, upper, &bot.workspace_id)
            .context("These bots could not be reordered. Refresh and try again.")?;
        let order = Order {
            workspace: bot.workspace_id.clone(),
            position,
            revision,
        };
        Ok(Some(Placement {
            changes,
            order: Some(order),
        }))
    }

    pub fn section_index(&self, moving: Uuid, anchor: Uuid, after: bool) -> Option<usize> {
        let sections = &self.sections.items;
        let current = sections.iter().position(|section| section.id == moving)?;
        let index = sections
            .iter()
            .filter(|section| section.id != moving)
            .position(|section| section.id == anchor)?
            + usize::from(after);
        (index != current).then_some(index)
    }
}
