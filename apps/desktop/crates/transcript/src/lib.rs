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
#[cfg(feature = "ui-frames")]
mod frame;
#[cfg(all(debug_assertions, feature = "ui-frames"))]
pub use frame::FrameToolResult;
mod group;
mod interaction;
mod keyboard;
mod markdown;
mod media;
pub use media::{ComposerFile, StagedAttachments, message_attachment};
mod model;
mod output;
mod patch;
mod pictures;
mod plugin;
mod prefetch;
mod previews;
mod projection;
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
pub use bot_history::{BotAction, BotDelivery, BotPending, BotState};
pub use cache::save_connection_previews;
pub use cache::{Kind as PreviewKind, PreviewStorage, Snapshot as SavedPreview};
pub use cache::{
    clear_connection_previews, clear_transcript_previews, register_verified_connection,
    retire_transcripts,
};
use desktop_core::Client;
pub use feed::{ModelFallback, QueueUpdate, SessionProgress, SessionSummaryUpdate};
use feed::{Request, Source, Update};
use gpui::{Context, EventEmitter, FollowMode, ListAlignment, ListState, Task, Window, px};
use model::History;
pub use plugin::{AppAttribution, PluginAppRequest, PluginPlacement, PluginTab};
pub use quote::QuotedPrompt;
pub use retry::RetryTurn;
use rows::{Disclosure, Kind, Line, Row};
pub use rows::{next_working_tick, worked_duration};
use std::collections::{HashMap, HashSet};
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

const HISTORY_OVERDRAW: f32 = 320.;

pub struct TranscriptPane {
    client: Client,
    session_id: String,
    harness_id: Option<String>,
    cache: Option<cache::SessionCache>,
    history: History,
    rows: Vec<Line>,
    disclosure: Disclosure,
    earlier_steps: render::EarlierSteps,
    prefetch: prefetch::Prefetch,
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
    pub fn is_setting_up(&self) -> bool {
        self.history.setups.iter().any(|s| s.running())
    }

    pub fn has_snapshot(&self) -> bool {
        self.ready && self.connection.is_none()
    }

    pub fn can_release(&self) -> bool {
        self.has_snapshot()
            && self.pending.is_empty()
            && self.ticker.is_none()
            && self.history.active_agents.is_empty()
            && self.pending_question().is_none()
            && !self.has_open_bot_thread()
            && !self.search.open
            && self.tool_reveal.is_none()
            && self.media.idle()
    }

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
        #[cfg(target_os = "macos")]
        desktop_ui::source::register(cx);
        let subagent =
            matches!(source, Some(Source::Subagent(_))).then_some(subagent::Availability::Loading);
        let bot_thread = source
            .as_ref()
            .map_or(bot_thread::Page::Conversation, bot_thread::Page::new);
        let conversation = matches!(source, Some(Source::BotConversation { .. }))
            .then(|| bot_history::Conversation::new(&client, &session_id, cx));
        let cache = if source.is_none() {
            cache::SessionCache::pending(&client, &session_id, cx)
        } else {
            None
        };
        let feed = source.map(|source| source.subscribe(&client, &session_id, cx));
        cx.on_release(|pane, cx| {
            pane.remember_position(cx);
            if let Some(conversation) = &mut pane.conversation {
                conversation.typing.release(cx);
            }
        })
        .detach();
        let list = ListState::new(0, ListAlignment::Top, px(HISTORY_OVERDRAW));
        #[cfg(debug_assertions)]
        cx.observe_global::<desktop_ui::Dimensions>(|pane, cx| {
            pane.list.remeasure();
            cx.notify();
        })
        .detach();
        list.set_follow_mode(FollowMode::Tail);
        let weak = cx.weak_entity();
        list.set_scroll_handler(move |_, _, cx| {
            let weak = weak.clone();
            cx.defer(move |cx| {
                let _ = weak.update(cx, |pane, cx| {
                    pane.selection.did_scroll();
                    pane.cancel_position_restore();
                    pane.prefetch.scrolled();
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
            prefetch: Default::default(),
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
                if matches!(request, Request::Older(_)) {
                    self.position_page_loaded(&request, cx);
                }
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
            Update::Conversation(history, log, preview) => {
                if let Some(conversation) = &mut self.conversation {
                    if let (Some(cache), Some(snapshot)) = (&mut self.cache, preview) {
                        cache.record(snapshot);
                    }
                    conversation.log = *log;
                    self.install_history(history, cx);
                }
            }
            Update::ResetHistory(history) => {
                self.pending.clear();
                self.errors.clear();
                self.prefetch = Default::default();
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
        self.ready = true;
        let previous = std::mem::replace(&mut self.history, history);
        self.schedule_usage_update(cx);
        self.tick_while_active(cx);
        self.project_update(Some(&previous), cx);
        self.restore_position(cx);
        self.continue_reveal(cx);
        self.continue_tool_reveal(None, cx);
    }

    fn tick_while_active(&mut self, cx: &mut Context<Self>) {
        if self.conversation.is_some()
            || (!self.history.turns.iter().any(|t| t.item.is_generating) && !self.is_setting_up())
        {
            self.ticker = None;
        } else if self.ticker.is_none() {
            let mut delay = self.history.next_working_tick();
            self.ticker = Some(cx.spawn(async move |weak, cx| {
                loop {
                    cx.background_executor().timer(delay).await;
                    let Ok(next) = weak.update(cx, |pane, cx| {
                        cx.notify();
                        pane.history.next_working_tick()
                    }) else {
                        break;
                    };
                    delay = next;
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
            Line::Message(row) if matches!(row.kind, Kind::Header { .. }) => row.worked_request(),
            Line::Message(row) if self.disclosure.tools.contains(&row.id) => row.tool_request(),
            _ => None,
        };
        if let Some(request) = request
            && !self.errors.contains_key(&request)
        {
            self.load(request, cx);
        }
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
    fn worked_request(&self) -> Option<Request> {
        let Kind::Header {
            implementation,
            expanded: true,
            ..
        } = self.kind
        else {
            return None;
        };
        let cursor = self.turn.worked_cursor(implementation)?;
        (cursor == "latest").then(|| Request::Details(self.turn.item.id.clone(), cursor.into()))
    }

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
