use super::{OpenSubagent, projection::Thread};
use crate::{feed::Request, model::History, reveal::DetailSearch};
use chrono::Utc;
use std::{collections::HashSet, sync::Arc};

const HISTORY_LIMIT: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub(crate) enum Availability {
    #[default]
    Loading,
    Available,
    Unavailable,
}

pub(crate) struct Update {
    pub availability: Availability,
    pub history: Option<History>,
}

pub(crate) struct Mirror {
    agent: OpenSubagent,
    search: Search,
    queued: Option<Request>,
    waiting: Option<Request>,
    visible: History,
    availability: Availability,
    finished_at: Option<String>,
}

impl Mirror {
    pub fn new(agent: OpenSubagent) -> Self {
        Self {
            agent,
            search: Search::default(),
            queued: None,
            waiting: None,
            visible: History::default(),
            availability: Availability::Loading,
            finished_at: None,
        }
    }

    pub fn snapshot(&mut self) {
        self.search = Search::default();
        self.queued = None;
    }

    pub fn reset(&mut self) {
        self.waiting = None;
        self.finished_at = None;
    }

    pub fn finished(&mut self, request: &Request) -> bool {
        if self.waiting.as_ref() != Some(request) {
            return false;
        }
        self.waiting = None;
        true
    }

    pub fn take_request(&mut self) -> Option<Request> {
        let request = self.queued.take()?;
        self.waiting = Some(request.clone());
        Some(request)
    }

    pub fn update(&mut self, parent: &History) -> Option<Update> {
        let thread = Thread::collect(parent, &self.agent);
        if self.queued.is_none()
            && self.waiting.is_none()
            && !self.agent.tool_call_id.trim().is_empty()
        {
            self.queued = self.search.next(parent, &thread);
        }
        let mut history = None;
        let availability = if thread.start().is_some() {
            if thread.running {
                self.finished_at = None;
            } else {
                self.finished_at
                    .get_or_insert_with(|| Utc::now().to_rfc3339());
            }
            let turns = thread.conversation(&self.visible.turns, self.finished_at.as_deref());
            let active_agents = parent.active_agents.for_turns(&turns);
            if self.visible.active_agents != active_agents
                || self.visible.turns.len() != turns.len()
                || !self
                    .visible
                    .turns
                    .iter()
                    .zip(&turns)
                    .all(|(a, b)| Arc::ptr_eq(a, b))
            {
                self.visible.turns = turns;
                self.visible.active_agents = active_agents;
                history = Some(self.visible.clone());
            }
            Availability::Available
        } else if self.queued.is_some() || self.waiting.is_some() || thread.starting {
            if self.availability == Availability::Available {
                Availability::Available
            } else {
                Availability::Loading
            }
        } else {
            if !self.visible.turns.is_empty() {
                self.visible = History::default();
                history = Some(History::default());
            }
            Availability::Unavailable
        };
        if self.availability == availability && history.is_none() {
            return None;
        }
        self.availability = availability;
        Some(Update {
            availability,
            history,
        })
    }
}

#[derive(Default)]
struct Search {
    inputs: HashSet<Request>,
    details: DetailSearch,
    older: HashSet<String>,
}

impl Search {
    fn next(&mut self, history: &History, thread: &Thread<'_>) -> Option<Request> {
        for (header, request) in &thread.inputs {
            if let Some(next) = header.and_then(|turn| self.details.next(turn)) {
                return Some(next);
            }
            if self.inputs.insert(request.clone()) {
                return Some(request.clone());
            }
        }
        if let Some(spawn) = thread.start()
            && !thread.missing_earlier()
        {
            return history
                .turns
                .iter()
                .filter(|turn| turn.item.sequence >= spawn.item.sequence)
                .find_map(|turn| self.details.next(turn));
        }
        if let Some(next) = history
            .turns
            .iter()
            .rev()
            .find_map(|turn| self.details.next(turn))
        {
            return Some(next);
        }
        if self.details.exhausted() || thread.starting || self.older.len() >= HISTORY_LIMIT {
            return None;
        }
        let cursor = history.before.as_ref()?;
        self.older
            .insert(cursor.clone())
            .then(|| Request::Older(cursor.clone()))
    }
}
