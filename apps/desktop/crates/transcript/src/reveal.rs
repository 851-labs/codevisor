use crate::{
    TranscriptPane,
    feed::Request,
    model::{History, Turn},
    rows::WorkLocation,
};
use gpui::{Context, ListOffset};
use std::collections::{HashMap, HashSet};

const TURN_LIMIT: usize = 12;
const VIEWPORT_FRACTION: f32 = 0.3;

pub(crate) struct ToolReveal {
    tool_call_id: String,
    pages: DetailSearch,
    waiting: Option<Request>,
}

#[derive(Default)]
pub(crate) struct DetailSearch {
    visited: HashMap<String, HashSet<(u64, String)>>,
}

enum Step {
    Load(Request),
    Show(WorkLocation),
}

impl TranscriptPane {
    pub fn reveal_tool(&mut self, tool_call_id: &str, cx: &mut Context<Self>) {
        if self.conversation.is_some() || tool_call_id.trim().is_empty() {
            return;
        }
        self.cancel_position_restore();
        self.search.cancel_reveal();
        self.quote = Default::default();
        self.tool_reveal = Some(ToolReveal::new(tool_call_id));
        self.continue_tool_reveal(None, cx);
        cx.notify();
    }

    pub(crate) fn continue_tool_reveal(
        &mut self,
        finished: Option<&Request>,
        cx: &mut Context<Self>,
    ) {
        let Some(search) = &mut self.tool_reveal else {
            return;
        };
        if !self.ready || search.waiting.as_ref() != finished {
            return;
        }
        match search.next(&self.history) {
            Some(Step::Load(request)) => {
                search.waiting = Some(request.clone());
                self.load(request, cx);
            }
            Some(Step::Show(location)) => {
                self.tool_reveal = None;
                self.list.pause_following_tail();
                let id = location.expand(&mut self.disclosure);
                self.project(cx);
                if let Some(item_ix) = self.rows.iter().position(|row| row.id() == id) {
                    let height = self.list.viewport_bounds().size.height;
                    self.list.scroll_to(ListOffset {
                        item_ix,
                        offset_in_item: -(height * VIEWPORT_FRACTION),
                    });
                }
            }
            None => self.tool_reveal = None,
        }
    }
}

impl ToolReveal {
    fn new(id: &str) -> Self {
        Self {
            tool_call_id: id.to_owned(),
            pages: DetailSearch::default(),
            waiting: None,
        }
    }

    fn next(&mut self, history: &History) -> Option<Step> {
        let mut newest = history.turns.iter().rev().filter(|turn| {
            turn.item.role == "assistant" && turn.item.origin.as_deref() != Some("event")
        });
        for turn in newest.clone() {
            if let Some(location) = WorkLocation::tool(turn, &self.tool_call_id) {
                if turn.item.plan_document.is_some()
                    && turn.plan_at.is_none()
                    && let Some(request) = self.pages.next(turn)
                {
                    return Some(Step::Load(request));
                }
                return Some(Step::Show(location));
            }
        }
        newest
            .find_map(|turn| self.pages.next(turn))
            .map(Step::Load)
    }
}

impl DetailSearch {
    pub fn exhausted(&self) -> bool {
        self.visited.len() >= TURN_LIMIT
    }

    pub fn next(&mut self, turn: &Turn) -> Option<Request> {
        let cursor = turn.earlier.as_ref()?;
        let id = &turn.item.id;
        if self.exhausted() && !self.visited.contains_key(id) {
            return None;
        }
        let cursors = self.visited.entry(id.clone()).or_default();
        cursors
            .insert((turn.item.revision, cursor.clone()))
            .then(|| Request::Details(id.clone(), cursor.clone()))
    }
}

#[cfg(test)]
mod tests;
