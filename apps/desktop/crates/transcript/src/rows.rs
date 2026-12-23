mod timeline;
pub(crate) use timeline::{archive, timeline};

use crate::group::{self, Step};
use crate::{
    interaction::Interaction,
    model::{Content, History, Key, Turn},
    tool::Tool,
};
use chrono::{DateTime, Utc};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Kind {
    Older,
    User,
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
    Fragment(Key, std::ops::Range<usize>),
    File(usize),
    PendingImage(String),
    Plugins,
    Compaction,
    Error,
}

#[derive(Clone)]
pub(crate) struct Row {
    pub id: String,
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
    Setup(Arc<crate::setup::Setup>),
    Interaction(Arc<Interaction>),
    Message(Row),
}

impl Line {
    pub fn id(&self) -> &str {
        match self {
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
            (Self::Message(a), Self::Message(b)) => {
                Arc::ptr_eq(&a.turn, &b.turn) && a.kind == b.kind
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
}

pub(crate) fn project(history: &History, disclosure: &Disclosure) -> Vec<Row> {
    let mut rows = Vec::new();
    if history.before.is_some()
        && let Some(first) = history.turns.first()
    {
        rows.push(Row {
            id: "older".into(),
            turn: first.clone(),
            kind: Kind::Older,
            depth: 0,
            gap: 20.,
        });
    }
    for turn in &history.turns {
        if turn.item.origin.as_deref() == Some("event") {
            continue;
        }
        let mut builder = Builder {
            turn,
            rows: &mut rows,
            disclosure,
            first: true,
        };
        if turn.item.role == "user" {
            builder.push(Kind::User, "user", 0);
        } else {
            builder.assistant(history.questions.current().is_some_and(|q| !q.in_turn()));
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
            id: format!("{}:{key}", self.turn.item.id),
            turn: self.turn.clone(),
            kind,
            depth,
            gap: if !self.first {
                12.
            } else if self.turn.item.role == "user"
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
        self.push(Kind::Block(key.clone()), &format!("entry:{}", key.1), depth);
    }

    fn assistant(&mut self, waiting: bool) {
        let turn = self.turn;
        let response = turn.response().map(|(key, _)| key);
        let mut work = [Vec::new(), Vec::new()];
        let mut images = Vec::new();
        let mut running = false;
        for (key, block) in &turn.blocks {
            if Some(key) == response || block.parent.is_some() {
                continue;
            }
            if let Content::Text(msg) = &block.content
                && msg.text.trim().is_empty()
            {
                continue;
            }
            if let Content::Tool(tool) = &block.content {
                running |= !tool.settled();
                if tool.kind == "image_generation" {
                    if tool.generated.is_none() {
                        images.push(key);
                    }
                    continue;
                }
            }
            work[usize::from(turn.plan_at.is_some_and(|at| key.0 > at))].push(key);
        }
        if turn.item.compaction.is_some() {
            self.push(Kind::Compaction, "compact", 0);
        }
        self.section(false, &work[0], response.is_some());
        if turn
            .item
            .plan_document
            .as_ref()
            .is_some_and(|s| !s.is_empty())
        {
            self.push(Kind::Plan, "plan", 0);
        }
        self.section(true, &work[1], false);
        if !turn.item.apps.is_empty() {
            self.push(Kind::Plugins, "plugins", 0);
        }
        for image in images {
            self.block(image, 0);
        }
        self.response(response);
        if turn.item.is_generating
            && !waiting
            && (turn.thinking || (response.is_none() && !running))
        {
            self.push(Kind::Activity, "activity", 0);
        }
        if !turn.item.is_generating
            && turn
                .item
                .stop_detail
                .as_ref()
                .is_some_and(|s| !s.is_empty())
        {
            self.push(Kind::Error, "error", 0);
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
                Segment::File(index) => {
                    self.push(Kind::File(*index), &format!("file:{ordinal}:{index}"), 0)
                }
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
            // Swift applies trailing space to the previous segment. The list
            // measures leading padding on the following row instead.
            if ordinal > 0
                && let Some(row) = self.rows.last_mut()
            {
                row.gap = match segments[ordinal - 1] {
                    Segment::Markdown(_) => 10.,
                    Segment::File(_) | Segment::Pending(_) => 8.,
                };
            }
        }
    }

    fn section(&mut self, implementation: bool, work: &[&Key], answer: bool) {
        let t = self.turn;
        let deferred = t.earlier.is_some() && (!implementation || t.item.plan_resumed_at.is_some());
        let expandable = deferred || !work.is_empty();
        let split = t.item.plan_document.is_some();
        let shows_duration = if implementation {
            t.item.plan_resumed_at.is_some()
        } else {
            !split && (answer || t.thinking)
        };
        if !expandable && !shows_duration {
            return;
        }
        let name = if implementation {
            "implementation"
        } else {
            "planning"
        };
        let key = format!("{}:{name}", t.item.id);
        let live = t.live_work() && (implementation || !split);
        let expanded = expandable && self.disclosure.sections.get(&key).copied().unwrap_or(live);
        self.push(
            Kind::Header {
                implementation,
                expandable,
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
        let steps = group::steps(t, work);
        let earlier_key = format!("{name}:history");
        let earlier_id = format!("{}:{earlier_key}", t.item.id);
        let hidden = if self.disclosure.tools.contains(&earlier_id) {
            0
        } else {
            group::hidden_count(&steps)
        };
        if hidden > 0 {
            self.push(Kind::EarlierSteps(hidden), &earlier_key, 0);
        }
        for step in steps.into_iter().skip(hidden) {
            match step {
                Step::Text(key) => self.block(key, 0),
                Step::Agent(key) => {
                    self.block(key, 0);
                    self.children(key, 1);
                }
                Step::Tools(keys) => self.group(&keys),
            }
        }
    }

    fn group(&mut self, keys: &[&Key]) {
        let name = format!("group:{}", keys[0].1);
        let id = format!("{}:{name}", self.turn.item.id);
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
        let Content::Tool(tool) = &self.turn.blocks[key].content else {
            return;
        };
        let id = format!("{}:entry:{}", self.turn.item.id, key.1);
        if depth > 8 || !self.disclosure.tools.contains(&id) {
            return;
        }
        for (child, block) in &self.turn.blocks {
            if block.parent.as_ref() == Some(&tool.id) && key != child {
                self.block(child, depth);
                self.children(child, depth + 1);
            }
        }
    }
}

impl Row {
    pub fn tool(&self) -> Option<&Tool> {
        if let Kind::Block(key) = &self.kind
            && let Content::Tool(tool) = &self.turn.blocks[key].content
        {
            return Some(tool);
        }
        None
    }

    pub fn text(&self) -> Option<&str> {
        let item = &self.turn.item;
        match &self.kind {
            Kind::User => Some(&item.text),
            Kind::Plan => item.plan_document.as_deref(),
            Kind::File(index) => Some(&item.attachments[*index].name),
            Kind::Fragment(key, range) => match &self.turn.blocks[key].content {
                Content::Text(msg) => msg.text.get(range.clone()),
                _ => None,
            },
            Kind::Block(key) => match &self.turn.blocks[key].content {
                Content::Text(msg) => Some(&msg.text),
                Content::Tool(tool) => Some(&tool.title),
                _ => None,
            },
            Kind::Group { label, .. } => Some(label),
            Kind::Error => item.stop_detail.as_deref(),
            _ => None,
        }
    }
}

pub(crate) fn worked(turn: &Turn, implementation: bool, now: DateTime<Utc>) -> String {
    let item = &turn.item;
    let split = item.plan_document.is_some();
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
