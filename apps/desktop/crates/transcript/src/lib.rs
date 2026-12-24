mod accounts;
mod api;
mod attachment;
mod attachment_group;
mod bot_history;
mod bot_thread;
mod cache;
mod drag;
mod excerpt;
mod feed;
mod find_index;
mod group;
mod interaction;
mod keyboard;
mod markdown;
mod media;
pub use media::{ComposerFile, StagedAttachments};
mod model;
mod output;
mod pictures;
mod plugin;
mod previews;
mod prompts;
pub mod question;
mod question_view;
mod quote;
mod read_file;
mod render;
mod retry;
mod reveal;
mod rows;
mod search;
mod segments;
mod selection;
mod setup;
pub use setup::live::{LiveWorktree, WorktreeChanged, WorktreeProgress};
mod subagent;
mod tool;
mod viewer;
pub use viewer::OpenWorkspacePage;
mod workflow;

pub use accounts::{AutoResume, CancelAutoResume, OpenHarnessAccounts};
pub use api::Attachment;
pub use bot_history::{BotAction, BotDelivery, BotPending};
pub use cache::{clear_transcript_previews, register_verified_connection, retire_transcripts};
use desktop_core::Client;
pub use feed::{ModelFallback, QueueUpdate, SessionProgress, SessionSummaryUpdate};
use feed::{Request, Source, Update};
use gpui::{Context, EventEmitter, FollowMode, ListAlignment, ListState, Task, Window, px};
use model::History;
pub use plugin::AppAttribution;
pub use quote::QuotedPrompt;
pub use retry::RetryTurn;
use rows::{Disclosure, Kind, Line, Row};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
pub use subagent::OpenSubagent;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranscriptEvent {
    Quote(String),
    OpenFile(String),
    RefreshSession,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenDocument {
    pub path: String,
    pub line: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenMarkdownLink {
    pub url: String,
    pub destination: desktop_browser::BrowserLinkDestination,
}

pub struct DismissLivePreview;

pub struct TranscriptPane {
    client: Client,
    session_id: String,
    harness_id: Option<String>,
    cache: Option<cache::SessionCache>,
    history: History,
    rows: Vec<Line>,
    disclosure: Disclosure,
    earlier_steps: render::EarlierSteps,
    list: ListState,
    focus: gpui::FocusHandle,
    host: Option<question_view::Host>,
    conversation: Option<bot_history::Conversation>,
    bot_thread: bot_thread::Page,
    subagent: Option<subagent::Availability>,
    search: search::Search,
    documents: markdown::Documents,
    selection: selection::Selection,
    media: media::Media,
    workspace_opener: Option<Box<OpenWorkspacePage>>,
    plugins: plugin::PluginApps,
    retry_enabled: bool,
    usage: accounts::Usage,
    tool_reveal: Option<reveal::ToolReveal>,
    quote: quote::Reveal,
    output_pages: HashMap<String, usize>,
    feed: Option<feed::Subscription>,
    pending: HashSet<Request>,
    errors: HashMap<Request, String>,
    connection: Option<String>,
    ready: bool,
    ticker: Option<Task<()>>,
}

impl EventEmitter<TranscriptEvent> for TranscriptPane {}
impl EventEmitter<SessionSummaryUpdate> for TranscriptPane {}
impl EventEmitter<QueueUpdate> for TranscriptPane {}
impl EventEmitter<ModelFallback> for TranscriptPane {}
impl EventEmitter<SessionProgress> for TranscriptPane {}
impl EventEmitter<OpenDocument> for TranscriptPane {}
impl EventEmitter<OpenHarnessAccounts> for TranscriptPane {}
impl EventEmitter<OpenMarkdownLink> for TranscriptPane {}
impl EventEmitter<DismissLivePreview> for TranscriptPane {}
impl EventEmitter<CancelAutoResume> for TranscriptPane {}
impl EventEmitter<RetryTurn> for TranscriptPane {}
impl EventEmitter<OpenSubagent> for TranscriptPane {}

impl TranscriptPane {
    pub fn new(
        client: Client,
        session_id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(
            client,
            session_id,
            Source::Chat { capture: false },
            window,
            cx,
        )
    }

    fn open(
        client: Client,
        session_id: String,
        source: Source,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::create(client, session_id, Some(source), window, cx)
    }

    pub fn new_pending(
        client: Client,
        session_id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::create(client, session_id, None, window, cx)
    }

    fn create(
        client: Client,
        session_id: String,
        source: Option<Source>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let subagent =
            matches!(source, Some(Source::Subagent(_))).then_some(subagent::Availability::Loading);
        let bot_thread = source
            .as_ref()
            .map_or(bot_thread::Page::Conversation, bot_thread::Page::new);
        let conversation = matches!(source, Some(Source::BotConversation))
            .then(|| bot_history::Conversation::new(&client, &session_id, cx));
        let cache = if source.is_none() {
            cache::SessionCache::pending(&client, &session_id, cx)
        } else {
            None
        };
        let feed = source.map(|source| source.subscribe(&client, &session_id, cx));
        cx.on_release(|pane, cx| {
            if let Some(conversation) = &mut pane.conversation {
                conversation.typing.release(cx);
            }
        })
        .detach();
        let list = ListState::new(0, ListAlignment::Top, px(320.));
        list.set_follow_mode(FollowMode::Tail);
        let weak = cx.weak_entity();
        list.set_scroll_handler(move |event, _, cx| {
            let near_top = event.visible_range.start == 0 && !event.is_following_tail;
            let weak = weak.clone();
            cx.defer(move |cx| {
                let _ = weak.update(cx, |pane, cx| {
                    pane.selection.did_scroll();
                    if near_top && let Some(request) = pane.earlier_request() {
                        pane.load(request, cx);
                    }
                    cx.notify();
                });
            });
        });
        let focus = cx.focus_handle();
        cx.on_focus_out(&focus, window, |pane, _, _, cx| pane.reset_selection(cx))
            .detach();
        Self {
            plugins: plugin::PluginApps::new(window, cx),
            workspace_opener: None,
            media: media::Media::new(client.clone(), cx),
            client,
            session_id,
            harness_id: None,
            cache,
            history: History::default(),
            rows: Vec::new(),
            disclosure: Disclosure::default(),
            earlier_steps: Default::default(),
            list,
            focus,
            host: None,
            conversation,
            bot_thread,
            subagent,
            search: search::Search::new(window, cx),
            documents: Default::default(),
            selection: Default::default(),
            retry_enabled: false,
            usage: Default::default(),
            tool_reveal: None,
            quote: Default::default(),
            output_pages: HashMap::new(),
            feed,
            pending: HashSet::new(),
            errors: HashMap::new(),
            connection: None,
            ready: false,
            ticker: None,
        }
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if let Some(feed) = &self.feed {
            let _ = feed.requests.try_send(Request::Refresh);
        }
        self.errors.clear();
        self.media
            .thumbnails
            .update(cx, |cache, _| cache.retry_failed());
        self.media
            .excerpts
            .update(cx, |cache, _| cache.retry_failed());
        cx.notify();
    }

    fn receive(&mut self, update: Update, cx: &mut Context<Self>) {
        match update {
            Update::RefreshSession => cx.emit(TranscriptEvent::RefreshSession),
            Update::SessionSummary(update) => self.publish_summary(*update, cx),
            Update::Queue(update) => return cx.emit(*update),
            Update::ModelFallback(notice) => return cx.emit(*notice),
            Update::Progress(progress) => return cx.emit(progress),
            Update::Thread(Some(details)) => self.bot_thread.install(details, &self.client, cx),
            Update::Thread(None) => {
                self.ready = false;
                cx.emit(bot_thread::Back);
            }
            Update::Connection(status) => {
                self.connection = if self.cached_display().is_some() {
                    status.map(|_| "Reconnecting…".into())
                } else {
                    status
                };
                self.remeasure_error();
            }
            Update::Finished(request, error) => {
                self.pending.remove(&request);
                if let Some(error) = error {
                    self.errors.insert(request.clone(), error);
                }
                self.list.remeasure();
                if matches!(request, Request::Older(_) | Request::Details(..)) {
                    self.continue_reveal(cx);
                }
                self.continue_tool_reveal(Some(&request), cx);
            }
            Update::Subagent(update) => {
                self.subagent = Some(update.availability);
                if let Some(history) = update.history {
                    self.install_history(history, cx);
                }
                self.ready = update.availability != subagent::Availability::Loading;
            }
            Update::Conversation(history, log) => {
                if let Some(conversation) = &mut self.conversation {
                    conversation.log = *log;
                    self.install_history(history, cx);
                }
            }
            Update::ResetHistory(history) => {
                self.pending.clear();
                self.errors.clear();
                self.history = History::default();
                self.install_history(history, cx);
            }
            Update::Latest(history, snapshot) => {
                if let Some(cache) = &mut self.cache {
                    cache.record(snapshot);
                }
                self.install_history(history, cx);
            }
            Update::ForgetSnapshot(scope) => {
                self.forget_snapshot(scope, cx);
                self.connection = Some("Couldn’t verify access to this chat.".into());
                self.remeasure_error();
            }
            Update::History(history) => self.install_history(history, cx),
        }
        cx.notify();
    }

    fn install_history(&mut self, mut history: History, cx: &mut Context<Self>) {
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
                && old.live_work()
                && !new.live_work()
            {
                self.disclosure.finish_live_work(old);
            }
        }
        self.ready = true;
        self.history = history;
        self.schedule_usage_update(cx);
        self.tick_while_active(cx);
        self.project(cx);
        self.continue_reveal(cx);
        self.continue_tool_reveal(None, cx);
    }

    fn tick_while_active(&mut self, cx: &mut Context<Self>) {
        if self.conversation.is_some()
            || (!self.history.turns.iter().any(|t| t.item.is_generating)
                && !self.history.setups.iter().any(|s| s.running()))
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
        if let Some(feed) = &self.feed
            && self.pending.insert(request.clone())
        {
            self.errors.remove(&request);
            let _ = feed.requests.try_send(request);
            cx.notify();
        }
    }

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
        if self.feed.is_none() {
            return;
        }
        let mut rows = if let Some(conversation) = &self.conversation {
            conversation.rows(&self.history, &self.disclosure, self.interactive())
        } else if self.host.is_some() {
            rows::timeline(&self.history, &self.disclosure)
        } else {
            rows::archive(&self.history, &self.disclosure)
        };
        if let (Some(Line::Message(last)), Some(Line::Message(previous))) =
            (rows.last_mut(), self.rows.last())
            && last.id == previous.id
            && let (Kind::Waiting(current), Kind::Waiting(shown)) = (&mut last.kind, &previous.kind)
        {
            std::sync::Arc::make_mut(current).retain_previous(shown);
        }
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
                || (self.bot_thread.is_reader() || self.conversation.is_some())
                    && i == rows.len() - suffix
                || rows[i].message().is_some_and(|row| row.kind == Kind::Error)
                || (old == 0) != (i == 0)
                || (old + 1 == self.rows.len()) != (i + 1 == rows.len())
            {
                self.list.remeasure_items(i..i + 1);
            }
        }
        self.selection.remap(&rows);
        let lost_pip = self.plugins.reconcile(&rows);
        self.rows = rows;
        if lost_pip {
            self.remeasure_apps(cx);
        }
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
        if !self.disclosure.toggle(row) {
            return;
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
        let payload = self.tool()?.deferred.as_ref()?;
        let id = if self.turn.mirrored_agents.is_some() {
            payload["detailResource"]["itemId"].as_str()?.to_owned()
        } else {
            self.turn.item.id.clone()
        };
        Some(Request::Tool(
            id,
            key.clone(),
            self.turn.blocks[key].revision,
        ))
    }
}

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
