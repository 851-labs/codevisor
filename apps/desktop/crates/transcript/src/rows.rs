mod bot;
mod history;
mod location;
mod timeline;
pub(crate) use bot::bot_timeline;
pub(crate) use history::EarlierHistory;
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
pub(crate) const MESSAGE_ACTION_HEIGHT: f32 = 22.;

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
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Kind {
    Older,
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
            earlier_history: None,
            turn: self.turn.clone(),
            kind,
            depth,
            gap: if !self.first && self.rows.last().is_some_and(Row::is_commentary) {
                MESSAGE_ACTION_HEIGHT + 2.
            } else if !self.first {
                12.
            } else if self.turn.item.role == "user"
                && !self.turn.is_marker()
                && self
                    .rows
                    .last()
                    .is_some_and(|row| row.turn.item.role == "assistant")
            {
                34.
            } else {
                20.
            },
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
        self.section(false, &work.sections[0], work.response.is_some());
        if turn
            .item
            .plan_document
            .as_ref()
            .is_some_and(|s| !s.is_empty())
        {
            self.push(Kind::Plan, "plan", 0);
        }
        self.section(true, &work.sections[1], false);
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
            && (turn.thinking || (work.response.is_none() && !work.running))
        {
            let thinking_history = self
                .rows
                .last()
                .filter(|row| turn.thinking && Arc::ptr_eq(&row.turn, turn))
                .and_then(|row| row.earlier_history.clone());
            self.push(Kind::Activity, "activity", 0);
            if let Some(row) = self.rows.last_mut() {
                row.earlier_history = thinking_history;
            }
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

    fn section(&mut self, implementation: bool, work: &[&Key], answer: bool) {
        let t = self.turn;
        let deferred = t.earlier.is_some() && (!implementation || t.item.plan_resumed_at.is_some());
        let has_content = deferred || !work.is_empty();
        let split = t.split_by_plan();
        let shows_duration = if implementation {
            t.item.plan_resumed_at.is_some()
        } else {
            !split && (answer || t.thinking)
        };
        if !has_content && !shows_duration {
            return;
        }
        let name = section_name(implementation);
        let key = t.row_id(name);
        let live = t.live_work() && (implementation || !split);
        let expanded = has_content && (live || self.disclosure.sections.get(&key) == Some(&true));
        self.push(
            Kind::Header {
                implementation,
                expandable: has_content && !live,
                expanded,
            },
            name,
            0,
        );
        if !expanded {
            return;
        }
        if deferred
            && (!implementation
                || !self
                    .rows
                    .iter()
                    .rev()
                    .take_while(|r| r.turn.item.id == t.item.id)
                    .any(|r| r.kind == Kind::Earlier))
        {
            self.push(Kind::Earlier, "earlier", 0);
        }
        self.worked_steps(name, &group::steps(t, work));
    }

    fn group(&mut self, keys: &[&Key]) {
        let name = group_key(keys[0]);
        let id = self.turn.row_id(&name);
        let expanded = self.disclosure.tools.contains(&id);
        let label = group::summary(self.turn, keys, expanded);
        self.push(Kind::Group { label, expanded }, &name, 0);
        if expanded {
            for key in keys {
                self.block(key, 0);
                if let Some(row) = self.rows.last_mut() {
                    row.gap = 8.;
                }
                self.children(key, 1);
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
    fn is_commentary(&self) -> bool {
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
    let live = item.is_generating && (implementation || !split);
    let parse = |s: &String| s.parse::<DateTime<Utc>>().ok();
    let start = start.and_then(parse);
    let end = if live { Some(now) } else { end.and_then(parse) };
    let Some((start, end)) = start.zip(end) else {
        return match (live, split) {
            (true, _) => "Working for 0s",
            (false, true) => "Worked",
            _ => "Worked for a moment",
        }
        .to_owned();
    };
    let seconds = (end - start).num_seconds().max(0);
    if !live && seconds == 0 {
        return "Worked for a moment".to_owned();
    }
    let prefix = if live { "Working" } else { "Worked" };
    if seconds < 60 {
        format!("{prefix} for {seconds}s")
    } else {
        format!("{prefix} for {}m {}s", seconds / 60, seconds % 60)
    }
}
