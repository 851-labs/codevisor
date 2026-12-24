use super::{Order, Placement, Roster, Row};
use crate::{conversation::Bot, sections::position};
use anyhow::{Context as _, Result};
use uuid::Uuid;

impl Roster {
    pub fn placement(
        &self,
        rows: &[Row],
        moving: &str,
        target: usize,
        after: bool,
    ) -> Result<Option<Placement>> {
        let Some(source) = self.by_id(moving).filter(|c| !c.bot.is_archived) else {
            return Ok(None);
        };
        let bot = &source.bot;
        match rows.get(target).copied() {
            Some(Row::Section(id)) if self.sections.membership(&bot.id) != Some(id) => {
                return Ok(self.move_bot(moving, Some(id)).map(|changes| Placement {
                    changes,
                    order: None,
                }));
            }
            Some(row @ Row::Bot(_))
                if self
                    .bot(row)
                    .is_none_or(|b| b.is_archived || b.matches(moving)) =>
            {
                return Ok(None);
            }
            Some(Row::Archived | Row::Saved(..)) | None => return Ok(None),
            _ => {}
        }

        let boundary = target + usize::from(after);
        let above = rows[..boundary]
            .iter()
            .rev()
            .find(|&&row| self.bot(row).is_none_or(|b| !b.matches(moving)));
        let (section, previous) = match above {
            None => (None, None),
            Some(Row::Section(id)) => (Some(*id), None),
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
        let insert = previous
            .and_then(|p| {
                siblings
                    .iter()
                    .position(|c| c.bot.server_id == p.server_id && c.bot.id == p.id)
            })
            .map_or(0, |i| i + 1);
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

    pub fn section_index(
        &self,
        rows: &[Row],
        moving: Uuid,
        target: usize,
        below: impl FnOnce(usize, usize) -> bool,
    ) -> Option<usize> {
        let id = match *rows.get(target)? {
            Row::Archived => return None,
            Row::Section(id) => id,
            row => {
                let bot = self.bot(row).filter(|b| !b.is_archived)?;
                let Some(id) = self.sections.membership(&bot.id) else {
                    return Some(0);
                };
                id
            }
        };
        let index = self
            .sections
            .items
            .iter()
            .filter(|section| section.id != moving)
            .position(|section| section.id == id)?;
        let first = rows[..=target]
            .iter()
            .rposition(|&row| row == Row::Section(id))?;
        let members = rows[first + 1..]
            .iter()
            .take_while(|row| matches!(row, Row::Bot(_)))
            .count();
        Some(index + usize::from(below(first, first + members)))
    }
}
