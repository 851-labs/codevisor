use super::{Disclosure, Kind, Line, project};
use crate::model::History;
use std::{collections::HashSet, sync::Arc};

pub(crate) fn timeline(history: &History, disclosure: &Disclosure) -> Vec<Line> {
    build(history, disclosure, false)
}

pub(crate) fn archive(history: &History, disclosure: &Disclosure) -> Vec<Line> {
    build(history, disclosure, true)
}

fn build(history: &History, disclosure: &Disclosure, read_only: bool) -> Vec<Line> {
    let mut lines = Vec::new();
    if history.before.is_none() {
        append_setups(&mut lines, history, None);
    }
    let mut rows = project(history, disclosure).into_iter().peekable();
    let pending = history.questions.card();
    let owner = history.pending_owner();
    let mut seen = HashSet::new();
    for (index, turn) in history.turns.iter().enumerate() {
        let mut error = None;
        while let Some(row) = rows.next_if(|row| Arc::ptr_eq(&row.turn, turn)) {
            if row.kind == Kind::Error {
                error = Some(row);
            } else {
                lines.push(Line::Message(row));
            }
        }
        let item = &turn.item;
        if item.origin.as_deref() == Some("event") {
            continue;
        }
        let extra = pending.filter(|_| owner == Some(index));
        for card in item.cards().chain(extra) {
            let card = match pending {
                Some(current) if current.key == card.key => current,
                _ if card.is_pending() && !read_only => continue,
                _ => card,
            };
            if seen.insert(&card.key) {
                lines.push(Line::Interaction(card.clone()));
            }
        }
        lines.extend(error.map(Line::Message));
        let id = if item.role == "user" {
            item.message_id.as_ref().unwrap_or(&item.id)
        } else {
            &item.id
        };
        append_setups(&mut lines, history, Some(id));
    }
    if owner.is_none()
        && let Some(card) = pending
    {
        lines.push(Line::Interaction(card.clone()));
    }
    lines
}

fn append_setups(lines: &mut Vec<Line>, history: &History, id: Option<&String>) {
    lines.extend(
        history
            .setups
            .iter()
            .filter(|s| s.after_item_id.as_ref() == id)
            .cloned()
            .map(Line::Setup),
    );
}
