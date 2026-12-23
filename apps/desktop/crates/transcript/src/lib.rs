//! Virtualized Codevisor conversation. The pane owns its session subscription.
//! Composer, question handling and session actions belong to the chat host.

mod api;
mod attachment;
mod attachment_group;
mod drag;
mod feed;
mod find_index;
mod group;
mod interaction;
mod markdown;
mod media;
mod model;
mod output;
mod pictures;
pub mod question;
mod question_view;
mod quote;
mod read_file;
mod render;
mod rows;
mod search;
mod segments;
mod selection;
mod setup;
mod tool;
mod viewer;
mod workflow;

use api::Api;
use desktop_core::Client;
use feed::{Request, Update};
use gpui::{Context, EventEmitter, FollowMode, ListAlignment, ListState, Task, Window, px};
use model::History;
use rows::{Disclosure, Kind, Line, Row};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranscriptEvent {
    Quote(String),
    OpenFile(String),
    RefreshSession,
}

pub struct TranscriptPane {
    client: Client,
    history: History,
    rows: Vec<Line>,
    disclosure: Disclosure,
    list: ListState,
    focus: gpui::FocusHandle,
    host: Option<question_view::Host>,
    search: search::Search,
    documents: markdown::Documents,
    selection: selection::Selection,
    media: media::Media,
    quote: quote::Reveal,
    output_pages: HashMap<String, usize>,
    requests: async_channel::Sender<Request>,
    pending: HashSet<Request>,
    errors: HashMap<Request, String>,
    connection: Option<String>,
    ready: bool,
    _stream: Task<()>,
    _inbox: Task<()>,
    ticker: Option<Task<()>>,
}

impl EventEmitter<TranscriptEvent> for TranscriptPane {}

impl TranscriptPane {
    pub fn new(
        client: Client,
        session_id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let api = Api::new(client.clone(), &session_id);
        let (requests, rx) = async_channel::unbounded();
        let (tx, inbox) = async_channel::bounded(8);
        let stream = desktop_ui::run(cx, feed::run(api, rx, tx), |pane, result, _| {
            if let Err(error) = result {
                pane.connection = Some(error.to_string());
            }
        });
        let inbox = cx.spawn(async move |weak, cx| {
            while let Ok(update) = inbox.recv().await {
                if weak
                    .update(cx, |pane, cx| pane.receive(update, cx))
                    .is_err()
                {
                    break;
                }
            }
        });
        let list = ListState::new(0, ListAlignment::Top, px(320.));
        list.set_follow_mode(FollowMode::Tail);
        let weak = cx.weak_entity();
        list.set_scroll_handler(move |event, _, cx| {
            let near_top = event.visible_range.start == 0 && !event.is_following_tail;
            let weak = weak.clone();
            cx.defer(move |cx| {
                let _ = weak.update(cx, |pane, cx| {
                    pane.selection.did_scroll();
                    if near_top && let Some(cursor) = &pane.history.before {
                        pane.load(Request::Older(cursor.clone()), cx);
                    }
                    cx.notify();
                });
            });
        });
        cx.on_release(|pane, cx| {
            if let Some(viewer) = pane.media.viewer.take() {
                viewer.release(cx);
            }
        })
        .detach();
        Self {
            media: media::Media::new(client.clone(), cx),
            client,
            history: History::default(),
            rows: Vec::new(),
            disclosure: Disclosure::default(),
            list,
            focus: cx.focus_handle(),
            host: None,
            search: search::Search::new(window, cx),
            documents: Default::default(),
            selection: Default::default(),
            quote: Default::default(),
            output_pages: HashMap::new(),
            requests,
            pending: HashSet::new(),
            errors: HashMap::new(),
            connection: None,
            ready: false,
            _stream: stream,
            _inbox: inbox,
            ticker: None,
        }
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        let _ = self.requests.try_send(Request::Refresh);
        self.errors.clear();
        cx.notify();
    }

    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.dismiss_viewer(window, cx);
        self.reset_selection(cx);
        self.search.open = true;
        self.search.input.update(cx, |input, cx| {
            input.focus(window, cx);
            input.select_all(window, cx);
        });
        self.search_rows(true, cx);
        cx.notify();
    }

    fn keyboard(
        &mut self,
        event: &gpui::KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.question_focused(window, cx) {
            return;
        }
        let key = &event.keystroke;
        if let Some(viewer) = &self.media.viewer {
            match key.key.as_str() {
                "escape" => self.dismiss_viewer(window, cx),
                _ if viewer.is_document() && key.modifiers.secondary(cx) => return,
                "space" => self.toggle_size(cx),
                "left" => self.step_viewer(-1, window, cx),
                "right" => self.step_viewer(1, window, cx),
                "c" if key.modifiers.secondary(cx) => self.copy_preview(cx),
                _ => return,
            }
            cx.stop_propagation();
            return;
        }
        if key.key == "escape"
            && (self.selection.extent.is_some()
                || !self.search.open && gpui_base::TextSelection::has_selection(window, cx))
        {
            self.reset_selection(cx);
            gpui_base::TextSelection::clear(window, cx);
            cx.stop_propagation();
            return;
        }
        if key.modifiers.secondary(cx) && key.key == "a" {
            self.select_transcript(&gpui_component::input::SelectAll, window, cx);
            return;
        }
        if key.modifiers.secondary(cx) && key.key == "f" {
            self.find(window, cx);
            cx.stop_propagation();
            return;
        }
        if self.search.open
            || key.modifiers.control
            || key.modifiers.shift
            || key.modifiers.alt
            || key.modifiers.platform
        {
            return;
        }
        let page = (self.list.viewport_bounds().size.height - px(32.)).max(px(24.));
        match key.key.as_str() {
            "home" => self.list.scroll_to(gpui::ListOffset::default()),
            "end" => self.list.set_follow_mode(FollowMode::Tail),
            "pageup" => self.list.scroll_by(-page),
            "pagedown" => self.list.scroll_by(page),
            "up" => self.list.scroll_by(px(-24.)),
            "down" => self.list.scroll_by(px(24.)),
            _ => return,
        }
        if self.list.logical_scroll_top().item_ix == 0
            && let Some(cursor) = &self.history.before
            && !self.list.is_following_tail()
        {
            self.load(Request::Older(cursor.clone()), cx);
        }
        cx.stop_propagation();
        cx.notify();
    }

    fn receive(&mut self, update: Update, cx: &mut Context<Self>) {
        match update {
            Update::RefreshSession => cx.emit(TranscriptEvent::RefreshSession),
            Update::Connection(status) => self.connection = status,
            Update::Finished(request, error) => {
                let older = matches!(request, Request::Older(_));
                self.pending.remove(&request);
                if let Some(error) = error {
                    self.errors.insert(request, error);
                }
                if older {
                    self.continue_reveal(cx);
                }
                self.list.remeasure();
            }
            Update::History(mut history) => {
                history.questions.reconcile(&self.history.questions);
                history.settle_pending();
                for old in self
                    .history
                    .turns
                    .iter()
                    .rev()
                    .filter(|t| t.item.is_generating)
                {
                    if let Some(new) = history
                        .turns
                        .iter()
                        .rev()
                        .find(|t| t.item.id == old.item.id)
                        && new.live_work() != old.live_work()
                    {
                        for key in ["planning", "implementation"] {
                            self.disclosure
                                .sections
                                .remove(&format!("{}:{key}", old.item.id));
                        }
                    }
                }
                self.ready = true;
                self.history = history;
                self.tick_while_active(cx);
                self.project(cx);
            }
        }
        cx.notify();
    }

    fn tick_while_active(&mut self, cx: &mut Context<Self>) {
        if !self.history.turns.iter().any(|t| t.item.is_generating)
            && !self.history.setups.iter().any(|s| s.running())
        {
            self.ticker = None;
        } else if self.ticker.is_none() {
            self.ticker = Some(cx.spawn(async move |weak, cx| {
                loop {
                    cx.background_executor().timer(Duration::from_secs(1)).await;
                    if weak.update(cx, |_, cx| cx.notify()).is_err() {
                        break;
                    }
                }
            }));
        }
    }

    fn load(&mut self, request: Request, cx: &mut Context<Self>) {
        if self.pending.insert(request.clone()) {
            self.errors.remove(&request);
            let _ = self.requests.try_send(request);
            cx.notify();
        }
    }

    // GPUI asks for visible and overscan rows. Do not hydrate hidden tool
    // bodies, older detail pages or setup logs as a side effect of projection.
    fn load_visible(&mut self, line: &Line, cx: &mut Context<Self>) {
        let request = match line {
            Line::Setup(setup) => setup.request(self),
            Line::Message(row)
                if row.kind == Kind::Earlier && row.turn.earlier.as_deref() == Some("latest") =>
            {
                Some(Request::Details(row.turn.item.id.clone(), "latest".into()))
            }
            Line::Message(row) if self.disclosure.tools.contains(&row.id) => row.tool_request(),
            _ => None,
        };
        if let Some(request) = request
            && !self.errors.contains_key(&request)
        {
            self.load(request, cx);
        }
    }

    fn project(&mut self, cx: &mut Context<Self>) {
        let rows = if self.host.is_some() {
            rows::timeline(&self.history, &self.disclosure)
        } else {
            rows::archive(&self.history, &self.disclosure)
        };
        let (prefix, suffix) = common_ends(&self.rows, &rows);
        if prefix + suffix != rows.len() || self.rows.len() != rows.len() {
            self.list.splice_focusable(
                prefix..self.rows.len() - suffix,
                rows[prefix..rows.len() - suffix]
                    .iter()
                    .map(|row| self.question_focus(row)),
            );
        }
        for i in (0..prefix).chain(rows.len() - suffix..rows.len()) {
            let old = if i < prefix {
                i
            } else {
                self.rows.len() - (rows.len() - i)
            };
            if !rows[i].unchanged(&self.rows[old])
                || (old == 0) != (i == 0)
                || (old + 1 == self.rows.len()) != (i + 1 == rows.len())
            {
                self.list.remeasure_items(i..i + 1);
            }
        }
        self.selection.remap(&rows);
        self.rows = rows;
        if self.search.open {
            self.search_rows(false, cx);
        }
        cx.notify();
    }

    fn toggle(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some((index, row)) = self
            .rows
            .iter()
            .enumerate()
            .find_map(|(i, line)| line.message().filter(|r| r.id == id).map(|r| (i, r)))
        else {
            return;
        };
        match row.kind {
            Kind::Header { expanded, .. } => {
                self.disclosure.sections.insert(id.into(), !expanded);
            }
            _ => {
                if !self.disclosure.tools.remove(id) {
                    self.disclosure.tools.insert(id.into());
                }
            }
        }
        self.list.pause_following_tail();
        self.list.remeasure_items(index..index + 1);
        self.project(cx);
    }
}

impl Row {
    fn tool_request(&self) -> Option<Request> {
        let Kind::Block(key) = &self.kind else {
            return None;
        };
        self.tool()?.deferred.as_ref()?;
        Some(Request::Tool(
            self.turn.item.id.clone(),
            key.clone(),
            self.turn.blocks[key].revision,
        ))
    }
}

// Preserve measured heights and GPUI's logical anchor across prepends and disclosures.
fn common_ends(old: &[Line], new: &[Line]) -> (usize, usize) {
    let prefix = old
        .iter()
        .zip(new)
        .take_while(|(a, b)| a.same_slot(b))
        .count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a.same_slot(b))
        .count();
    (prefix, suffix)
}
#[cfg(test)]
mod interaction_tests;
#[cfg(test)]
mod tests;
