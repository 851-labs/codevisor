use super::{Id, Row, Target};
use desktop_ui::sidebar_drag::{self, Cue, Slot};
use gpui::{Bounds, Pixels, Point, ScrollHandle};
use std::ops::Range;

#[cfg(test)]
mod tests;

#[derive(Clone)]
pub(super) struct Entry {
    pub target: Target,
    pub row: Option<Row>,
    pub parent: Option<Row>,
    pinnable: bool,
    range: Range<usize>,
}

fn same_row(a: &Option<Row>, b: &Option<Row>) -> bool {
    match (a, b) {
        (Some(left), Some(right)) => left.same_target(right),
        (None, None) => true,
        _ => false,
    }
}

impl Entry {
    fn same_slot(&self, other: &Self) -> bool {
        self.target == other.target
            && self.range == other.range
            && self.pinnable == other.pinnable
            && same_row(&self.row, &other.row)
            && same_row(&self.parent, &other.parent)
    }

    fn accepts(&self, source: &Self) -> bool {
        if !source.pinnable
            && matches!(
                self.target,
                Target::Header(Id::Pinned) | Target::Workspace(Id::Pinned, _)
            )
        {
            return false;
        }
        self.target == source.target || self.target.accepts(&source.target)
    }

    fn measure(
        &self,
        source: &Self,
        mut bounds: impl FnMut(usize) -> Option<Bounds<Pixels>>,
    ) -> Option<Slot> {
        let head = bounds(self.range.start)?;
        if let (Target::Workspace(group, _), Target::Header(id)) = (&source.target, &self.target) {
            let current = group == id || (group.nested() && *id == Id::List);
            return Some(Slot::heading(head, current));
        }
        let tail = bounds(self.range.end.checked_sub(1)?)?;
        Some(Slot::row(head.union(&tail)))
    }
}

#[derive(Default)]
pub(in crate::desk::sidebar) struct Regions {
    entries: Vec<Entry>,
    open: Vec<(usize, usize)>,
}

pub(super) struct Placement<'a> {
    pub destination: &'a Entry,
    pub after: bool,
    pub cue: Cue,
}

impl Regions {
    pub(super) fn same_layout(&self, other: &Self) -> bool {
        self.entries.len() == other.entries.len()
            && self
                .entries
                .iter()
                .zip(&other.entries)
                .all(|(a, b)| a.same_slot(b))
    }

    fn close(&mut self, index: usize, level: usize) {
        while let Some(&(depth, slot)) = self.open.last() {
            if depth < level {
                return;
            }
            self.entries[slot].range.end = index;
            self.open.pop();
        }
    }

    pub(in crate::desk::sidebar) fn header(&mut self, index: usize, group: &Id) {
        self.close(index, 0);
        if *group != Id::Archive {
            self.open.push((0, self.entries.len()));
            self.entries.push(Entry {
                target: Target::Header(group.clone()),
                row: None,
                parent: None,
                pinnable: true,
                range: index..index + 1,
            });
        }
    }

    pub(in crate::desk::sidebar) fn boundary(&mut self, index: usize, depth: usize) {
        self.close(index, depth + 1);
    }

    pub(in crate::desk::sidebar) fn workspace(
        &mut self,
        index: usize,
        depth: usize,
        group: &Id,
        row: &Row,
        parent: Option<Row>,
        pinnable: bool,
    ) -> Target {
        let target = if let Some(ancestor) = &parent {
            Target::Child(ancestor.at.clone(), row.at.clone())
        } else {
            Target::Workspace(group.clone(), row.at.clone())
        };
        self.open.push((depth + 1, self.entries.len()));
        self.entries.push(Entry {
            target: target.clone(),
            row: Some(row.clone()),
            parent,
            pinnable,
            range: index..index + 1,
        });
        target
    }

    pub(in crate::desk::sidebar) fn tab(&mut self, index: usize, row: &Row, id: String) -> Target {
        let target = Target::Tab(row.at.clone(), id);
        self.entries.push(Entry {
            target: target.clone(),
            row: Some(row.clone()),
            parent: None,
            pinnable: false,
            range: index..index + 1,
        });
        target
    }

    pub(in crate::desk::sidebar) fn finish(mut self, count: usize) -> Self {
        self.close(count, 0);
        self
    }

    pub(super) fn source(
        &self,
        from: &Target,
        scroll: &ScrollHandle,
    ) -> Option<(Entry, Bounds<Pixels>)> {
        let mut matches = self.entries.iter().filter(|entry| &entry.target == from);
        let entry = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        Some((entry.clone(), scrolled(scroll, entry.range.start)?))
    }

    pub(super) fn placement(
        &self,
        source: &Entry,
        center: Point<Pixels>,
        scroll: &ScrollHandle,
    ) -> Option<Placement<'_>> {
        self.resolve(source, center, |i| scrolled(scroll, i))
    }

    fn resolve(
        &self,
        source: &Entry,
        center: Point<Pixels>,
        bounds: impl Fn(usize) -> Option<Bounds<Pixels>>,
    ) -> Option<Placement<'_>> {
        let mut current = None;
        let mut entries = Vec::new();
        let mut slots = Vec::new();
        for entry in &self.entries {
            if !entry.accepts(source) {
                continue;
            }
            if entry.target == source.target && current.replace(slots.len()).is_some() {
                return None;
            }
            slots.push(entry.measure(source, &bounds)?);
            entries.push(entry);
        }
        if !matches!(source.target, Target::Header(..))
            && !slots.iter().any(|slot| {
                slot.span.top() - gpui::px(1.) <= center.y
                    && center.y <= slot.span.bottom() + gpui::px(1.)
            })
        {
            return None;
        }
        if slots
            .iter()
            .any(|slot| slot.current_header && slot.span.contains(&center))
        {
            return None;
        }
        let first = usize::from(matches!(source.target, Target::Workspace(..)));
        let dest = sidebar_drag::destination(&slots, current?, center, first)?;
        let destination = entries[dest.anchor];
        let after = dest.after;
        Some(Placement {
            destination,
            after,
            cue: dest.cue,
        })
    }
}

fn scrolled(scroll: &ScrollHandle, index: usize) -> Option<Bounds<Pixels>> {
    let mut frame = scroll.bounds_for_item(index)?;
    frame.origin += scroll.offset();
    Some(frame)
}
