mod log;
mod outbox;
mod pane;
mod parts;
#[cfg(test)]
mod tests;
mod typing;

pub(crate) use log::{Log, Message, Page};
use outbox::Outbox;
pub use outbox::{BotAction, BotDelivery, BotPending};
pub use pane::BotState;
pub(crate) use pane::Conversation;
pub(crate) use typing::Step;
use typing::Typing;

use crate::{
    api::Item,
    model::Turn,
    rows::{Kind, Line, Row},
};
use chrono::{DateTime, TimeDelta, Utc};
use markdown::mdast::Node;
use std::ops::Range;

const MOMENT_GAP: TimeDelta = TimeDelta::minutes(15);
const GROUP_SPACING: f32 = 2.;
const BETWEEN_GROUPS: f32 = 12.;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Author {
    pub id: String,
    pub name: String,
    pub harness_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Bubble {
    pub author: Option<Author>,
    pub sent_at: Option<DateTime<Utc>>,
    pub local: bool,
    pub delivery: Option<BotDelivery>,
    blocks: Vec<Range<usize>>,
}

pub(crate) struct Layout<'a> {
    pub timestamp: Option<DateTime<Utc>>,
    pub name: Option<&'a str>,
    pub author: Option<&'a Author>,
    pub tail: bool,
    pub gap: f32,
}

impl Bubble {
    pub fn new(item: &Item, author: Option<Author>) -> Self {
        Self {
            author,
            local: false,
            delivery: None,
            sent_at: item.started_at.as_ref().and_then(|time| time.parse().ok()),
            blocks: Vec::new(),
        }
    }

    pub fn block(&self, kind: &Kind) -> bool {
        matches!(kind, Kind::Fragment(_, range) if self.blocks.contains(range))
    }

    fn starts_moment(&self, previous: Option<&Self>) -> bool {
        let Some(current) = self.sent_at else {
            return false;
        };
        let Some(previous) = previous else {
            return true;
        };
        previous
            .sent_at
            .is_some_and(|time| current - time > MOMENT_GAP)
    }

    fn follows(&self, previous: &Self) -> bool {
        self.author == previous.author && !self.starts_moment(Some(previous))
    }
}

fn message(line: &Line) -> Option<&Turn> {
    let row = line.message()?;
    (row.kind != Kind::Older && row.turn.bubble.is_some()).then_some(&row.turn)
}

impl<'a> Layout<'a> {
    pub fn at(lines: &'a [Line], index: usize) -> Option<Self> {
        let current = message(lines.get(index)?)?;
        let bubble = current.bubble.as_deref()?;
        let previous = index.checked_sub(1).and_then(|i| message(&lines[i]));
        let next = lines.get(index + 1).and_then(message);
        let last_message = previous.or_else(|| lines[..index].iter().rev().find_map(message));
        let timestamp = bubble.starts_moment(last_message.and_then(|turn| turn.bubble.as_deref()));
        let continues = previous.is_some_and(|turn| consecutive(turn, current));
        let tail = !next.is_some_and(|turn| consecutive(current, turn));
        let author = bubble.author.as_ref();
        Some(Self {
            timestamp: bubble.sent_at.filter(|_| timestamp),
            name: author
                .map(|a| a.name.as_str())
                .filter(|name| !continues && !name.is_empty()),
            author,
            tail,
            gap: if continues {
                GROUP_SPACING
            } else {
                BETWEEN_GROUPS
            },
        })
    }
}

fn consecutive(first: &Turn, second: &Turn) -> bool {
    let Some((previous, current)) = first.bubble.as_deref().zip(second.bubble.as_deref()) else {
        return false;
    };
    first.item.role != "notice" && first.item.role == second.item.role && current.follows(previous)
}

pub(crate) fn copy_text(row: &Row) -> String {
    let text = row.text().unwrap_or_default();
    if row
        .turn
        .bubble
        .as_ref()
        .is_some_and(|bubble| bubble.block(&row.kind))
        && let Some(Node::Root(root)) = crate::markdown::parse(text)
        && let [Node::Code(code)] = root.children.as_slice()
    {
        return code.value.clone();
    }
    text.to_owned()
}
