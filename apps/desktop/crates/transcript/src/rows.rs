mod bot;
mod history;
mod location;
mod timeline;
pub(crate) use bot::bot_timeline;
pub(crate) use history::{EarlierHistory, TimelineMarks, TimelinePart};
pub(crate) use location::WorkLocation;
pub(crate) use timeline::{RowUpdate, archive, timeline};

use crate::{
    group,
    interaction::Interaction,
    model::{Content, History, Key, Turn, event::EventMarker},
    plugin::PluginApp,
    tool::Tool,
};
use chrono::{DateTime, Utc};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

const MAX_CHILD_DEPTH: usize = 8;
pub(super) const TURN_GAP: f32 = 20.;
pub(super) const RESPONSE_GAP: f32 = 14. + 1. + TURN_GAP;

fn section_name(implementation: bool) -> &'static str {
    if implementation {
        "implementation"
    } else {
        "planning"
    }
}

fn group_key(first: &Key) -> String {
    format!("group:{}", first.1)
}

fn entry_key(key: &Key) -> String {
    format!("entry:{}", key.1)
}

impl Turn {
    fn row_id(&self, key: &str) -> String {
        format!("{}:{key}", self.item.id)
    }

    fn split_by_plan(&self) -> bool {
        self.plan_at.is_some()
            || self
                .item
                .plan_document
                .as_ref()
                .is_some_and(|plan| !plan.is_empty())
    }

    fn section_ticks(&self, implementation: bool) -> bool {
        self.item.is_generating && (implementation || !self.split_by_plan())
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Kind {
    Older,
    Body(usize),
    User,
    Notice,
    Fork,
    Event(Arc<EventMarker>),
    Header {
        implementation: bool,
        expandable: bool,
        expanded: bool,
    },
    Earlier,
    EarlierSteps(usize),
    Group {
        label: String,
        latest: Key,
        expanded: bool,
    },
    Plan,
    Block(Key),
    Activity,
    Waiting(Arc<crate::subagent::Waiting>),
    Fragment(Key, std::ops::Range<usize>),
    File(usize, Option<Arc<str>>),
    PendingImage(String),
    Plugin(PluginApp),
    Compaction,
    Error,
}

#[derive(Clone)]
pub(crate) struct Row {
    pub id: String,
    pub timeline: Option<TimelineMarks>,
    pub earlier_history: Option<Arc<EarlierHistory>>,
    pub turn: Arc<Turn>,
    pub kind: Kind,
    pub depth: usize,
    pub gap: f32,
}

#[derive(Default)]
pub(crate) struct Disclosure {
    pub sections: HashMap<String, bool>,
    pub tools: HashSet<String>,
    pub questions: HashSet<String>,
}

#[derive(Clone)]
pub(crate) enum Line {
    BotTyping,
    Setup(Arc<crate::setup::Setup>),
    Interaction(Arc<Interaction>),
    Message(Row),
}

impl Line {
    pub fn id(&self) -> &str {
        match self {
            Self::BotTyping => "bot-typing",
            Self::Setup(s) => &s.id,
            Self::Interaction(card) => &card.key,
            Self::Message(r) => &r.id,
        }
    }

    pub fn focuses_picker(&self) -> bool {
        matches!(self, Self::Interaction(card) if matches!(card.content, crate::interaction::Content::Question(_)))
    }

    pub fn same_slot(&self, other: &Self) -> bool {
        self.id() == other.id() && self.focuses_picker() == other.focuses_picker()
    }

    pub fn unchanged(&self, old: &Self) -> bool {
        match (self, old) {
            (Self::BotTyping, Self::BotTyping) => true,
            (Self::Message(a), Self::Message(b)) => {
                Arc::ptr_eq(&a.turn, &b.turn)
                    && a.kind == b.kind
                    && a.timeline == b.timeline
                    && a.depth == b.depth
                    && a.gap == b.gap
            }
            (Self::Setup(a), Self::Setup(b)) => Arc::ptr_eq(a, b),
            (Self::Interaction(a), Self::Interaction(b)) => Arc::ptr_eq(a, b) || a == b,
            _ => false,
        }
    }

    pub fn message(&self) -> Option<&Row> {
        match self {
            Self::Message(r) => Some(r),
            _ => None,
        }
    }

    pub fn plugin(&self) -> Option<&PluginApp> {
        match &self.message()?.kind {
            Kind::Plugin(app) => Some(app),
            _ => None,
        }
    }
}

pub(crate) fn project(history: &History, disclosure: &Disclosure) -> Vec<Row> {
    project_from(history, disclosure, 0)
}

fn project_from(history: &History, disclosure: &Disclosure, start: usize) -> Vec<Row> {
    let mut rows = Vec::new();
    if start == 0
        && history.before.is_some()
        && let Some(first) = history.turns.first()
    {
        rows.push(Row::older(first));
    }
    let mut seen_apps = HashSet::new();
    let latest = history.turns.iter().rfind(|turn| {
        turn.item.role == "assistant" && turn.item.origin.as_deref() != Some("event")
    });
    for turn in &history.turns[start..] {
        if turn.item.origin.as_deref() == Some("event") && turn.item.role != "user" {
            continue;
        }
        let mut builder = Builder {
            turn,
            rows: &mut rows,
            disclosure,
            first: true,
        };
        if turn.is_fork() {
            seen_apps.clear();
            builder.push(Kind::Fork, "fork", 0);
        } else if let Some(event) = &turn.event {
            builder.push(Kind::Event(event.clone()), "event", 0);
        } else if turn.item.role == "user" {
            builder.push(Kind::User, "user", 0);
        } else if turn.item.role == "notice" && turn.bubble.is_some() {
            builder.push(Kind::Notice, "notice", 0);
        } else if turn.bubble.is_some() {
            builder.response(turn.response().map(|(key, _)| key));
        } else {
            builder.assistant(
                history.questions.current().is_some_and(|q| !q.in_turn()),
                &mut seen_apps,
            );
            if latest.is_some_and(|last| Arc::ptr_eq(last, turn))
                && !turn.item.is_generating
                && turn.item.has_stop_notice()
            {
                builder.push(Kind::Error, "error", 0);
            }
        }
        for (index, resource) in turn.item.unavailable.iter().enumerate() {
            builder.push(
                Kind::Body(index),
                &format!("retry-body:{}", resource.entry_key),
                0,
            );
        }
    }
    rows
}

struct Builder<'a> {
    rows: &'a mut Vec<Row>,
    turn: &'a Arc<Turn>,
    disclosure: &'a Disclosure,
    first: bool,
}

impl Builder<'_> {
    fn push(&mut self, kind: Kind, key: &str, depth: usize) {
        self.rows.push(Row {
            id: self.turn.row_id(key),
            timeline: None,
            earlier_history: None,
            turn: self.turn.clone(),
            depth,
            gap: if !self.first
                && !matches!(kind, Kind::Plugin(_))
                && self
                    .rows
                    .last()
                    .is_some_and(|row| matches!(row.kind, Kind::Plugin(_)))
            {
                14.
            } else if !self.first {
                12.
            } else if self.turn.item.role == "user"
                && !self.turn.is_marker()
                && self
                    .rows
                    .last()
                    .is_some_and(|row| row.turn.item.role == "assistant")
            {
                RESPONSE_GAP
            } else {
                TURN_GAP
            },
            kind,
        });
        self.first = false;
    }

    fn block(&mut self, key: &Key, depth: usize) {
        self.push(Kind::Block(key.clone()), &entry_key(key), depth);
    }

    fn assistant(&mut self, waiting: bool, seen_apps: &mut HashSet<String>) {
        let turn = self.turn;
        let work = group::Work::new(turn);
        if turn.item.compaction.is_some() {
            self.push(Kind::Compaction, "compact", 0);
        }
        let live_header = self.worked_sections(&work, waiting);
        for app in turn.plugin_apps() {
            if seen_apps.insert(app.view_id.clone()) {
                self.push(
                    Kind::Plugin(app.clone()),
                    &format!("plugin:{}", app.view_id),
                    0,
                );
            }
        }
        for image in work.images {
            self.block(image, 0);
        }
        self.response(work.response);
        if turn.item.is_generating
            && !waiting
            && !live_header
            && (turn.thinking || (work.response.is_none() && !work.running))
        {
            self.push(Kind::Activity, "activity", 0);
        }
    }

    fn response(&mut self, response: Option<&Key>) {
        use crate::segments::Segment;
        let segments = self.turn.segments();
        for (ordinal, segment) in segments.iter().enumerate() {
            match segment {
                Segment::Pending(name) => self.push(
                    Kind::PendingImage(name.clone()),
                    &format!("pending:{ordinal}"),
                    0,
                ),
                Segment::File(index, label) => self.push(
                    Kind::File(*index, label.clone()),
                    &format!("file:{ordinal}:{index}"),
                    0,
                ),
                Segment::Markdown(range) => {
                    let Some(key) = response else { continue };
                    let id = if ordinal == 0 {
                        format!("entry:{}", key.1)
                    } else {
                        format!("fragment:{}:{ordinal}", key.1)
                    };
                    self.push(Kind::Fragment(key.clone(), range.clone()), &id, 0);
                }
            }
            if ordinal > 0
                && let Some(row) = self.rows.last_mut()
            {
                row.gap = match segments[ordinal - 1] {
                    Segment::Markdown(_) => 10.,
                    Segment::File(..) | Segment::Pending(_) => 8.,
                };
            }
        }
    }

    fn children(&mut self, key: &Key, depth: usize) {
        let turn = self.turn;
        let Content::Tool(tool) = &turn.blocks[key].content else {
            return;
        };
        let id = turn.row_id(&entry_key(key));
        if depth > MAX_CHILD_DEPTH || !self.disclosure.tools.contains(&id) {
            return;
        }
        let Some(children) = turn.tools().children.get(&tool.id) else {
            return;
        };
        for child in children {
            if key != child {
                self.block(child, depth);
                self.children(child, depth + 1);
            }
        }
    }
}

impl Row {
    pub(crate) fn is_commentary(&self) -> bool {
        matches!(&self.kind, Kind::Block(key) if matches!(self.turn.blocks[key].content, Content::Text(_)))
    }

    pub fn tool(&self) -> Option<&Tool> {
        if let Kind::Block(key) = &self.kind
            && let Content::Tool(tool) = &self.turn.blocks[key].content
        {
            return Some(tool);
        }
        None
    }

    fn older(turn: &Arc<Turn>) -> Self {
        Self {
            id: "older".into(),
            timeline: None,
            earlier_history: None,
            turn: turn.clone(),
            kind: Kind::Older,
            depth: 0,
            gap: 20.,
        }
    }

    pub fn text(&self) -> Option<&str> {
        let item = &self.turn.item;
        match &self.kind {
            Kind::User | Kind::Notice => Some(&item.text),
            Kind::Plan => item.plan_document.as_deref(),
            Kind::File(index, _) => Some(&self.turn.projection().files[*index].name),
            Kind::Fragment(key, range) => match &self.turn.blocks[key].content {
                Content::Text(msg) => msg.text.get(range.clone()),
                _ => None,
            },
            Kind::Block(key) => match &self.turn.blocks[key].content {
                Content::Text(msg) => Some(&msg.text),
                Content::Tool(tool) => Some(match self.image_activity(tool) {
                    Some(image) => image.label(),
                    None => &tool.title,
                }),
                _ => None,
            },
            Kind::Group { label, .. } => Some(label),
            Kind::Waiting(waiting) => waiting.label.as_deref(),
            Kind::Error => item.stop_detail.as_deref(),
            _ => None,
        }
    }
}

pub(crate) fn worked(turn: &Turn, implementation: bool, now: DateTime<Utc>) -> String {
    let item = &turn.item;
    let split = turn.split_by_plan();
    let start = if implementation {
        item.plan_resumed_at
            .as_ref()
            .or(item.plan_proposed_at.as_ref())
    } else {
        item.started_at.as_ref()
    };
    let end = if !implementation && split {
        item.plan_proposed_at.as_ref().or(item.ended_at.as_ref())
    } else {
        item.ended_at.as_ref()
    };
    let live = turn.section_ticks(implementation);
    let prefix = if live && turn.live_work() {
        "Working"
    } else {
        "Worked"
    };
    let parse = |s: &String| s.parse::<DateTime<Utc>>().ok();
    let start = start.and_then(parse);
    let end = if live { Some(now) } else { end.and_then(parse) };
    let Some((start, end)) = start.zip(end) else {
        return match (live, split) {
            (true, _) => format!("{prefix} for 0s"),
            (false, true) => "Worked".into(),
            _ => "Worked for a moment".into(),
        };
    };
    let seconds = (end - start).num_seconds().max(0);
    if !live && seconds == 0 {
        return "Worked for a moment".to_owned();
    }
    format!("{prefix} for {}", worked_duration(seconds))
}

pub fn worked_duration(seconds: i64) -> String {
    match seconds.max(0) {
        s @ 0..60 => format!("{s}s"),
        s @ 60..3_600 => format!("{}m {}s", s / 60, s % 60),
        s @ 3_600..86_400 => format!("{}h {}m", s / 3_600, s / 60 % 60),
        s => format!("{}d {}h", s / 86_400, s / 3_600 % 24),
    }
}

pub fn next_working_tick(elapsed_ms: i64) -> u64 {
    (1_000 - elapsed_ms.max(0) % 1_000) as u64
}

impl History {
    pub(crate) fn next_working_tick(&self) -> std::time::Duration {
        let start = self
            .turns
            .iter()
            .rev()
            .find(|turn| turn.item.is_generating)
            .and_then(|turn| {
                let item = &turn.item;
                item.plan_resumed_at
                    .as_ref()
                    .or(item.plan_proposed_at.as_ref())
                    .or(item.started_at.as_ref())
            })
            .and_then(|s| s.parse::<DateTime<Utc>>().ok());
        let elapsed = start.map_or(0, |start| (Utc::now() - start).num_milliseconds());
        std::time::Duration::from_millis(next_working_tick(elapsed))
    }
}
