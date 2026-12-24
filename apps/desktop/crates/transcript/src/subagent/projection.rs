use super::OpenSubagent;
use crate::{
    api::Item,
    feed::Request,
    model::{Block, Content, History, Key, Turn},
    tool::Tool,
};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Copy)]
struct Entry<'a> {
    turn: &'a Turn,
    key: &'a Key,
    block: &'a Arc<Block>,
}

impl<'a> Entry<'a> {
    fn tool(self) -> Option<&'a Tool> {
        match &self.block.content {
            Content::Tool(tool) => Some(tool),
            _ => None,
        }
    }

    fn request(self) -> Request {
        Request::AgentInput(
            self.turn.item.id.clone(),
            self.key.clone(),
            self.block.revision,
        )
    }
}

enum Piece<'a> {
    Instruction(&'a Tool, &'a Turn),
    Work(Entry<'a>),
}

#[derive(Default)]
pub(super) struct Thread<'a> {
    spawn: Option<(&'a Tool, &'a Turn)>,
    pieces: Vec<(u64, Piece<'a>)>,
    pub starting: bool,
    pub running: bool,
    pub inputs: Vec<(Option<&'a Turn>, Request)>,
}

impl<'a> Thread<'a> {
    pub fn collect(history: &'a History, agent: &OpenSubagent) -> Self {
        if agent.tool_call_id.trim().is_empty() {
            return Self::default();
        }
        let turns = history
            .turns
            .iter()
            .map(Arc::as_ref)
            .filter(|t| t.item.role == "assistant");
        let id = agent.tool_call_id.as_str();
        let task = turns
            .clone()
            .rev()
            .find_map(|turn| turn.tool(id)?.task_id.as_deref())
            .or_else(|| agent.task_id.as_deref().filter(|id| !id.trim().is_empty()));
        let mut collector = Collector::default();
        for turn in turns.clone() {
            let index = turn.tools();
            let exact = index
                .keys
                .get(id)
                .filter(|_| turn.tool(id).is_some_and(|t| !t.agent_candidate()));
            for key in index.candidates.iter().chain(exact) {
                collector.register(
                    Entry {
                        turn,
                        key,
                        block: &turn.blocks[key],
                    },
                    id,
                    task,
                );
            }
        }
        let Collector {
            mut thread, runs, ..
        } = collector;
        if thread.spawn.is_none() {
            thread.starting &= !turns
                .clone()
                .any(|turn| turn.tools().children.contains_key(id));
            return thread;
        }
        thread.running = history.agent_running(id, task)
            || runs.iter().any(|run| history.active_agents.contains(run));
        for turn in turns {
            if turn.item.is_generating && !thread.running {
                thread.running = runs
                    .iter()
                    .copied()
                    .chain([id])
                    .any(|run| turn.tool(run).is_some_and(|tool| !tool.settled()));
            }
            for (parent, keys) in &turn.tools().children {
                if !runs.contains(parent.as_str()) {
                    continue;
                }
                for key in keys {
                    let entry = Entry {
                        turn,
                        key,
                        block: &turn.blocks[key],
                    };
                    thread.pieces.push((key.0, Piece::Work(entry)));
                }
            }
        }
        thread.pieces.sort_by_key(|(position, _)| *position);
        thread
    }

    pub fn start(&self) -> Option<&'a Turn> {
        self.spawn.map(|(_, turn)| turn)
    }

    pub fn missing_earlier(&self) -> bool {
        self.spawn.is_none_or(|(tool, _)| tool.continues)
    }

    pub fn conversation(&self, previous: &[Arc<Turn>], finished: Option<&str>) -> Vec<Arc<Turn>> {
        let Some((spawn, parent)) = self.spawn else {
            return Vec::new();
        };
        let mut conversation = Conversation::new(previous);
        if let Some(prompt) = spawn.prompt.as_deref().filter(|text| !text.is_empty()) {
            conversation.user(format!("prompt:{}", spawn.id), prompt);
        }
        let mut run = Run::new(&spawn.id, parent);
        for (_, piece) in &self.pieces {
            match piece {
                Piece::Instruction(tool, turn) => {
                    conversation.assistant(run, false, None);
                    if let Some(message) = &tool.message {
                        conversation.user(format!("follow-up:{}", tool.id), message);
                    }
                    run = Run::new(&tool.id, turn);
                }
                Piece::Work(entry) => run.entries.push(*entry),
            }
        }
        conversation.assistant(run, self.running, finished);
        conversation.turns
    }
}

#[derive(Default)]
struct Collector<'a> {
    thread: Thread<'a>,
    runs: HashSet<&'a str>,
    sent: HashSet<&'a str>,
}

impl<'a> Collector<'a> {
    fn register(&mut self, entry: Entry<'a>, id: &str, task: Option<&str>) {
        let Some(tool) = entry.tool() else { return };
        if tool.id.trim().is_empty() {
            return;
        }
        let opened = tool.id == id;
        let same_task = task.is_some() && tool.task_id.as_deref() == task;
        let agent = tool.is_agent(false);
        let needs_meta = opened
            || (task.is_some()
                && (agent || tool.message.is_some() || tool.deferred_field("rawInput")));
        if (needs_meta && tool.deferred_field("_meta"))
            || ((opened || same_task) && tool.deferred_field("rawInput"))
        {
            let header = tool.is_header().then_some(entry.turn);
            self.thread.inputs.push((header, entry.request()));
            return;
        }
        if !opened && !same_task {
            return;
        }
        if opened || agent {
            if !tool.has_input {
                self.thread.starting |=
                    opened && agent && entry.turn.item.is_generating && !tool.settled();
                return;
            }
            if !self.runs.insert(&tool.id) {
                return;
            }
            let first = self.thread.spawn.is_none();
            self.thread.spawn.get_or_insert((tool, entry.turn));
            if first && !tool.continues {
                return;
            }
        } else if entry.block.parent.is_some()
            || tool.message.as_deref().is_none_or(str::is_empty)
            || !self.sent.insert(&tool.id)
        {
            return;
        }
        self.thread
            .pieces
            .push((entry.key.0, Piece::Instruction(tool, entry.turn)));
    }
}

struct Run<'a> {
    id: &'a str,
    parent: &'a Turn,
    entries: Vec<Entry<'a>>,
}

impl<'a> Run<'a> {
    fn new(id: &'a str, parent: &'a Turn) -> Self {
        Self {
            id,
            parent,
            entries: Vec::new(),
        }
    }
}

struct Conversation<'a> {
    previous: HashMap<&'a str, &'a Arc<Turn>>,
    turns: Vec<Arc<Turn>>,
}

impl<'a> Conversation<'a> {
    fn new(previous: &'a [Arc<Turn>]) -> Self {
        Self {
            previous: previous
                .iter()
                .map(|turn| (turn.item.id.as_str(), turn))
                .collect(),
            turns: Vec::new(),
        }
    }

    fn user(&mut self, id: String, text: &str) {
        if let Some(&old) = self.previous.get(id.as_str())
            && old.item.text == text
        {
            self.turns.push(old.clone());
            return;
        }
        self.turns.push(Arc::new(Turn::new(Item {
            id,
            role: "user".into(),
            text: text.into(),
            ..Item::default()
        })));
    }

    fn assistant(&mut self, run: Run<'_>, live: bool, finished: Option<&str>) {
        if !live && run.entries.is_empty() {
            return;
        }
        let first = run.entries.first().map_or(run.parent, |e| e.turn);
        let last = run.entries.last().map_or(run.parent, |e| e.turn);
        let thinking = live
            && run.entries.last().is_none_or(|e| {
                e.block
                    .parent
                    .as_ref()
                    .is_some_and(|id| last.thinking_agents.contains(id))
            });
        let ended_at = if live {
            None
        } else {
            last.item.ended_at.as_deref().or(finished)
        };
        let id = format!("run:{}", run.id);
        let nested: HashSet<_> = run
            .entries
            .iter()
            .filter_map(|e| {
                let tool = e.tool()?;
                (!tool.is_agent(false) && e.turn.has_children(tool)).then(|| tool.id.clone())
            })
            .collect();
        if let Some(&old) = self.previous.get(id.as_str())
            && old.item.is_generating == live
            && old.thinking == thinking
            && old.mirrored_agents.as_ref() == Some(&nested)
            && old.item.started_at == first.item.started_at
            && old.item.ended_at.as_deref() == ended_at
            && old.blocks.len() == run.entries.len()
            && old
                .blocks
                .iter()
                .zip(&run.entries)
                .all(|((key, block), e)| key == e.key && Arc::ptr_eq(block, e.block))
        {
            self.turns.push(old.clone());
            return;
        }
        let mut turn = Turn::new(Item {
            id,
            role: "assistant".into(),
            is_generating: live,
            started_at: first.item.started_at.clone(),
            ended_at: ended_at.map(str::to_owned),
            ..Item::default()
        });
        turn.mirrored_agents = Some(nested);
        turn.thinking = thinking;
        turn.blocks.extend(
            run.entries
                .into_iter()
                .map(|e| (e.key.clone(), e.block.clone())),
        );
        turn.segments();
        self.turns.push(Arc::new(turn));
    }
}
