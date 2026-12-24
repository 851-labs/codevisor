use super::{Disclosure, Line, Mode, build};
use crate::model::{History, Turn};
use std::sync::Arc;

pub(crate) struct RowUpdate {
    pub keep: usize,
    pub lines: Vec<Line>,
}

impl RowUpdate {
    pub fn replace(lines: Vec<Line>) -> Self {
        Self { keep: 0, lines }
    }

    pub fn apply(self, rows: &mut Vec<Line>) {
        if self.keep == 0 {
            *rows = self.lines;
        } else {
            rows.truncate(self.keep);
            rows.extend(self.lines);
        }
    }

    pub fn streaming(
        previous: &History,
        next: &History,
        rows: &[Line],
        disclosure: &Disclosure,
        chat: bool,
    ) -> Option<Self> {
        let (old, settled) = previous.turns.split_last()?;
        let (current, prefix) = next.turns.split_last()?;
        if settled.is_empty()
            || !old.item.is_generating
            || old.item.id != current.item.id
            || previous.before != next.before
            || previous.questions.current().is_some()
            || next.questions.current().is_some()
            || !same_items(settled, prefix)
            || !same_items(&previous.setups, &next.setups)
            || next
                .setups
                .iter()
                .any(|setup| setup.after_item_id.as_ref() == Some(&current.item.id))
            || !independent(old)
            || !independent(current)
        {
            return None;
        }
        let count = rows
            .iter()
            .rev()
            .take_while(|line| {
                line.message()
                    .is_some_and(|row| Arc::ptr_eq(&row.turn, old))
            })
            .count();
        if count == 0 || count == rows.len() {
            return None;
        }
        let mode = if chat { Mode::Chat } else { Mode::Archive };
        let lines = build(next, disclosure, mode, settled.len());
        (!lines.is_empty()).then_some(Self {
            keep: rows.len() - count,
            lines,
        })
    }
}

fn independent(turn: &Turn) -> bool {
    turn.item.role == "assistant"
        && !matches!(turn.item.origin.as_deref(), Some("event" | "fork"))
        && !turn.is_marker()
        && turn.bubble.is_none()
        && turn.item.cards().next().is_none()
        && turn.plugin_apps().next().is_none()
}

fn same_items<T>(a: &[Arc<T>], b: &[Arc<T>]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(left, right)| Arc::ptr_eq(left, right))
}

#[cfg(test)]
mod tests;
