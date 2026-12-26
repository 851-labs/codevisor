mod stream;
use super::{Disclosure, Kind, Line, Row, project_from};
use crate::model::History;
use std::{collections::HashSet, sync::Arc};
pub(crate) use stream::RowUpdate;

pub(crate) fn timeline(history: &History, disclosure: &Disclosure) -> Vec<Line> {
    build(history, disclosure, Mode::Chat, 0)
}

pub(crate) fn archive(history: &History, disclosure: &Disclosure) -> Vec<Line> {
    build(history, disclosure, Mode::Archive, 0)
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Mode {
    Chat,
    Archive,
}

fn build(history: &History, disclosure: &Disclosure, mode: Mode, start: usize) -> Vec<Line> {
    let mut lines = Vec::new();
    if start == 0 && history.before.is_none() {
        append_setups(&mut lines, history, None);
    }
    let mut rows = project_from(history, disclosure, start)
        .into_iter()
        .peekable();
    let pending = history.questions.card();
    let owner = history.pending_owner();
    let mut seen = HashSet::new();
    for (index, turn) in history.turns.iter().enumerate().skip(start) {
        let mut error = None;
        while let Some(row) = rows.next_if(|row| Arc::ptr_eq(&row.turn, turn)) {
            if row.kind == Kind::Error {
                error = Some(row);
            } else {
                lines.push(Line::Message(row));
            }
        }
        let item = &turn.item;
        if turn.is_marker() {
            append_setups(
                &mut lines,
                history,
                Some(item.message_id.as_ref().unwrap_or(&item.id)),
            );
            continue;
        }
        if item.origin.as_deref() == Some("event") {
            continue;
        }
        let extra = pending.filter(|_| owner == Some(index));
        for card in item.cards().chain(extra) {
            let card = match pending {
                Some(current) if current.key == card.key => current,
                _ if card.is_pending() && mode != Mode::Archive => continue,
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
    if mode == Mode::Chat
        && pending.is_none()
        && let Some((turn, waiting)) = history.waiting_agents()
    {
        lines.push(Line::Message(Row {
            id: turn.row_id("waiting-on-agents"),
            timeline: None,
            earlier_history: None,
            turn: turn.clone(),
            kind: Kind::Waiting(Arc::new(waiting)),
            depth: 0,
            gap: 12.,
        }));
    }
    lines
}

pub(super) fn append_bot_message(lines: &mut Vec<Line>, mut row: Row) {
    if let Kind::Event(event) = &row.kind {
        let Some(event) = event.for_bot() else {
            return;
        };
        if event.thread_id.is_some()
            && let Some(Line::Message(previous)) = lines.last_mut()
            && let Kind::Event(open) = &mut previous.kind
            && open.thread_id == event.thread_id
        {
            Arc::make_mut(open)
                .events
                .extend(event.events.iter().cloned());
            return;
        }
        row.kind = Kind::Event(event);
        row.gap = 12.;
    }
    lines.push(Line::Message(row));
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
