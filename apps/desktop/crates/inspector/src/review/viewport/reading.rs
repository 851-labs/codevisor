use super::{Page, top_line};
use crate::review::files::Prepared;
use gpui::{App, Entity, Window};
use gpui_component::diff::{DiffLinePosition, DiffSide, DiffState};
use similar::DiffOp;
use std::{cell::RefCell, rc::Rc, sync::Arc};

pub(in crate::review) const CONTEXT: usize = 3;
pub(in crate::review) const MIN_FOLD: usize = 4;
pub(in crate::review) const STEP: usize = 20;
const MAX_FOLDS: usize = 8;

fn expanded_context(prepared: &Prepared, line: &DiffLinePosition) -> Option<DiffLinePosition> {
    let (edit, last) = prepared.find(line.path())?.edit_at(line)?;
    let DiffOp::Equal {
        old_index,
        new_index,
        len,
    } = edit
    else {
        return None;
    };
    let leading = if old_index == 0 && new_index == 0 {
        0
    } else {
        CONTEXT
    };
    let trailing = if last { 0 } else { CONTEXT };
    let hidden = len.checked_sub(leading + trailing)?;
    let start = match line.side() {
        DiffSide::Original => old_index,
        DiffSide::Modified => new_index,
    } + leading
        + 1;
    ((MIN_FOLD..=STEP).contains(&hidden) && (start..start + hidden).contains(&line.line())).then(
        || {
            DiffLinePosition::new(
                line.path().clone(),
                DiffSide::Modified,
                new_index + leading + 1,
            )
        },
    )
}

#[derive(Default)]
pub(in crate::review) struct Reading {
    pub(super) revealed: Vec<DiffLinePosition>,
    pub(super) pending: Option<DiffLinePosition>,
    last: Option<(DiffLinePosition, DiffLinePosition)>,
}

impl Reading {
    pub(in crate::review) fn observe(&mut self, prepared: &Prepared, line: &DiffLinePosition) {
        let Some(anchor) = expanded_context(prepared, line) else {
            return;
        };
        if self.revealed.last() == Some(&anchor) {
            return;
        }
        self.revealed.retain(|p| p != &anchor);
        if self.revealed.len() == MAX_FOLDS {
            self.revealed.remove(0);
        }
        self.revealed.push(anchor);
    }

    pub(super) fn refresh(&mut self, previous: &Page, next: &Page) {
        self.revealed.retain(|p| {
            previous
                .source(p.path())
                .is_some_and(|old| next.source(p.path()) == Some(old))
        });
        self.pending = None;
        self.last = None;
    }

    pub(super) fn anchor(&self, reported: Option<DiffLinePosition>) -> Option<DiffLinePosition> {
        if let Some((target, position)) = &self.last
            && reported.as_ref() == Some(position)
        {
            return Some(target.clone());
        }
        reported
    }

    pub(super) fn landed(&mut self, target: DiffLinePosition, reported: Option<DiffLinePosition>) {
        self.last = reported.map(|position| (target, position));
    }

    pub(in crate::review) fn record(
        this: &Rc<RefCell<Self>>,
        state: &Entity<DiffState>,
        prepared: &Arc<Prepared>,
        window: &mut Window,
    ) {
        let Some(target) = this.borrow_mut().pending.take() else {
            return;
        };
        let reading = this.clone();
        let prepared = prepared.clone();
        let state = state.downgrade();
        window.on_next_frame(move |_, cx: &mut App| {
            if let Some(state) = state.upgrade() {
                reading
                    .borrow_mut()
                    .landed(target, top_line(state.read(cx), &prepared));
            }
        });
    }
}
