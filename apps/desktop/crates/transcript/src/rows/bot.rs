use super::{Disclosure, Kind, Line, Row, project, timeline::append_bot_message};
use crate::model::{History, Turn};
use chrono::{DateTime, Utc};
use std::{collections::HashSet, sync::Arc};

type Moment = DateTime<Utc>;

pub(crate) fn bot_timeline(
    messages: &History,
    context: &History,
    disclosure: &Disclosure,
    interactive: bool,
) -> Vec<Line> {
    let stopped = stopped_turn(context);
    let mut rows = project(messages, disclosure);
    if messages.before.is_none()
        && context.before.is_some()
        && let Some(turn) = messages.turns.first().or_else(|| context.turns.first())
    {
        rows.insert(0, Row::older(turn));
    }
    if stopped.is_some() {
        while rows.last().is_some_and(|row| row.kind == Kind::Notice) {
            rows.pop();
        }
    }
    let mut timed = timed_rows(context, interactive).into_iter().peekable();
    let mut lines = Vec::with_capacity(rows.len() + timed.len());
    let placements = placements(&rows);
    for (row, placement) in rows.into_iter().zip(placements) {
        if row.kind != Kind::Older {
            while let Some(entry) = timed.next_if(|entry| entry.before(placement)) {
                entry.append(&mut lines);
            }
        }
        lines.push(Line::Message(row));
    }
    for entry in timed {
        entry.append(&mut lines);
    }
    if let Some(turn) = stopped {
        lines.push(line(turn, "error", Kind::Error));
    }
    lines
}

struct Timed {
    time: Option<Moment>,
    line: Line,
}

impl Timed {
    fn before(&self, placement: Option<Moment>) -> bool {
        self.time
            .is_some_and(|time| placement.is_none_or(|next| time < next))
    }

    fn append(self, lines: &mut Vec<Line>) {
        match self.line {
            Line::Message(row) => append_bot_message(lines, row),
            other => lines.push(other),
        }
    }
}

fn placements(rows: &[Row]) -> Vec<Option<Moment>> {
    let mut later = None;
    let mut times = vec![None; rows.len()];
    for (row, time) in rows.iter().zip(times.iter_mut()).rev() {
        if let Some(bubble) = &row.turn.bubble
            && !bubble.local
        {
            later = bubble.sent_at.or(later);
        }
        *time = later;
    }
    times
}

fn timed_rows(context: &History, interactive: bool) -> Vec<Timed> {
    let mut entries = Vec::new();
    let pending = context.questions.card();
    let owner = context.pending_owner();
    let mut cards = HashSet::new();
    let mut apps = HashSet::new();
    let starts = next_turn_starts(context);
    for (index, turn) in context.turns.iter().enumerate() {
        let item = &turn.item;
        if let Some(event) = &turn.event {
            entries.push(Timed {
                time: parse(&item.created_at)
                    .or_else(|| parse(&item.started_at))
                    .or(starts[index]),
                line: line(turn, "event", Kind::Event(event.clone())),
            });
            continue;
        }
        if item.role != "assistant" || item.origin.as_deref() == Some("event") {
            continue;
        }
        let ended = parse(&item.ended_at);
        for app in turn.plugin_apps() {
            if apps.insert(&app.view_id) {
                entries.push(Timed {
                    time: ended.or_else(|| parse(&item.started_at)),
                    line: line(
                        turn,
                        &format!("plugin:{}", app.view_id),
                        Kind::Plugin(app.clone()),
                    ),
                });
            }
        }
        let extra = pending.filter(|_| owner == Some(index));
        for card in item.cards().chain(extra) {
            let card = match pending {
                Some(current) if current.key == card.key => current,
                _ if card.is_pending() && interactive => continue,
                _ => card,
            };
            if cards.insert(&card.key) {
                entries.push(Timed {
                    time: ended,
                    line: Line::Interaction(card.clone()),
                });
            }
        }
    }
    if let Some(card) = pending
        && !cards.contains(&card.key)
    {
        entries.push(Timed {
            time: None,
            line: Line::Interaction(card.clone()),
        });
    }
    entries.sort_by_key(|entry| {
        (
            entry.time.is_none(),
            entry.time,
            entry.line.plugin().is_none(),
        )
    });
    entries
}

fn next_turn_starts(context: &History) -> Vec<Option<Moment>> {
    let mut next = None;
    let mut starts = vec![None; context.turns.len()];
    for (turn, start) in context.turns.iter().zip(starts.iter_mut()).rev() {
        *start = next;
        if turn.item.role == "assistant" {
            next = parse(&turn.item.started_at);
        }
    }
    starts
}

fn stopped_turn(context: &History) -> Option<&Arc<Turn>> {
    let latest = context.turns.iter().rfind(|turn| {
        turn.item.role == "assistant" && turn.item.origin.as_deref() != Some("event")
    })?;
    let item = &latest.item;
    (!item.is_generating && item.has_stop_notice()).then_some(latest)
}

fn parse(value: &Option<String>) -> Option<Moment> {
    value.as_deref()?.parse().ok()
}

fn line(turn: &Arc<Turn>, key: &str, kind: Kind) -> Line {
    Line::Message(Row {
        id: turn.row_id(key),
        timeline: None,
        earlier_history: None,
        turn: turn.clone(),
        kind,
        depth: 0,
        gap: 12.,
    })
}
