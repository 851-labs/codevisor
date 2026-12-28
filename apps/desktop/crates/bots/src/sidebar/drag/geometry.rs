use super::{BotDrop, Item, Roster, Row};
use desktop_ui::sidebar_drag::{Cue, Lift, Slot, destination};
use gpui::{Bounds, Pixels, Point};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Layout {
    viewport: Bounds<Pixels>,
    rows: Vec<Measured>,
}

struct Measured {
    index: usize,
    row: Row,
    bounds: Bounds<Pixels>,
}

#[derive(Debug, PartialEq)]
pub(super) enum Target {
    Bot(BotDrop),
    Section { anchor: Uuid, after: bool },
}

pub(super) struct Proposal {
    pub target: Target,
    pub cue: Cue,
    pub viewport: Bounds<Pixels>,
}

impl Layout {
    pub fn measure(
        &mut self,
        index: usize,
        row: Row,
        bounds: Bounds<Pixels>,
        viewport: Bounds<Pixels>,
    ) {
        if bounds.is_empty() || !bounds.intersects(&viewport) {
            return;
        }
        if self
            .rows
            .last()
            .is_some_and(|last| index <= last.index || bounds.top() < last.bounds.bottom())
        {
            self.rows.clear();
        }
        self.viewport = viewport;
        self.rows.push(Measured { index, row, bounds });
    }

    pub fn pressed(&self, index: usize, mouse: Point<Pixels>) -> Option<Bounds<Pixels>> {
        self.rows
            .iter()
            .find(|row| row.index == index && row.bounds.contains(&mouse))
            .map(|row| row.bounds)
    }

    pub fn proposal(
        &self,
        roster: &Roster,
        source: usize,
        item: &Item,
        lift: Lift,
        mouse: Point<Pixels>,
    ) -> Option<Proposal> {
        if !self.viewport.contains(&mouse) {
            return None;
        }
        let active = self
            .rows
            .iter()
            .take_while(|row| match row.row {
                Row::Section(id) => roster.sections.get(id).is_some(),
                row => roster.bot(row).is_some_and(|bot| !bot.is_archived),
            })
            .count();
        let rows = &self.rows[..active];
        let area = rows.first()?.bounds.union(&rows.last()?.bounds);
        if !area.contains(&mouse) {
            return None;
        }
        let ghost = lift.bounds(mouse);
        let (target, cue) = match item {
            Item::Bot(_) => Self::bot(rows, roster, source, ghost)?,
            Item::Section(_) => Self::section(rows, source, ghost)?,
        };
        Some(Proposal {
            target,
            cue,
            viewport: self.viewport,
        })
    }

    fn bot(
        rows: &[Measured],
        roster: &Roster,
        source: usize,
        ghost: Bounds<Pixels>,
    ) -> Option<(Target, Cue)> {
        let current = rows.iter().position(|row| row.index == source)?;
        let bot = roster.bot(rows[current].row)?;
        let section = roster.sections.membership(&bot.id);
        let slots: Vec<_> = rows
            .iter()
            .map(|row| match row.row {
                Row::Section(id) => Slot::heading(row.bounds, Some(id) == section),
                _ => Slot::row(row.bounds),
            })
            .collect();
        let drop = destination(&slots, current, ghost.center(), 0)?;
        let anchor = rows.get(drop.anchor)?;
        let target = match drop.cue {
            Cue::Header(_) => {
                let Row::Section(id) = anchor.row else {
                    return None;
                };
                BotDrop::Header(id)
            }
            Cue::Line(_) => BotDrop::Insert {
                anchor: anchor.index,
                after: drop.after,
            },
        };
        Some((Target::Bot(target), drop.cue))
    }

    fn section(rows: &[Measured], source: usize, ghost: Bounds<Pixels>) -> Option<(Target, Cue)> {
        let mut headers = Vec::new();
        let mut slots = Vec::<Slot>::new();
        for row in rows {
            if let Row::Section(id) = row.row {
                headers.push((row.index, id));
                slots.push(Slot::row(row.bounds));
            } else if let Some(block) = slots.last_mut() {
                block.span = block.span.union(&row.bounds);
            }
        }
        let current = headers.iter().position(|&(index, _)| index == source)?;
        let drop = destination(&slots, current, ghost.center(), 0)?;
        let (_, anchor) = *headers.get(drop.anchor)?;
        Some((
            Target::Section {
                anchor,
                after: drop.after,
            },
            drop.cue,
        ))
    }
}
