use super::{Log, Outbox, Typing};
use crate::{
    TranscriptPane, bot_thread,
    cache::{Kind, Revocation},
    feed::Source,
    model::History,
    rows::{self, Disclosure, Line},
};
use desktop_core::Client;
use gpui::{Context, FollowMode, Window};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum BotState {
    #[default]
    Loading,
    Ordinary,
    Active,
    Archived,
}

impl BotState {
    pub fn writable(self) -> bool {
        matches!(self, Self::Ordinary | Self::Active)
    }

    pub fn conversation(self) -> bool {
        matches!(self, Self::Active | Self::Archived)
    }
}

pub(crate) struct Conversation {
    pub log: Log,
    pub(crate) recent: bot_thread::Recent,
    pub(super) outbox: Outbox,
    pub typing: Typing,
    pub read_only: bool,
}

impl Conversation {
    pub fn new(client: &Client, session: &str, cx: &mut Context<TranscriptPane>) -> Self {
        Self {
            log: Log::default(),
            recent: Default::default(),
            outbox: Outbox::default(),
            typing: Typing::new(client, session, cx),
            read_only: false,
        }
    }

    pub fn rows(&self, context: &History, disclosure: &Disclosure, interactive: bool) -> Vec<Line> {
        let outbox = interactive.then_some(&self.outbox);
        self.log.rows(context, disclosure, outbox, self.read_only)
    }
}

impl Log {
    pub(super) fn rows(
        &self,
        context: &History,
        disclosure: &Disclosure,
        outbox: Option<&Outbox>,
        read_only: bool,
    ) -> Vec<Line> {
        let merged = outbox
            .filter(|_| !read_only)
            .and_then(|pending| pending.merge(&self.messages));
        let mut rows = rows::bot_timeline(
            merged.as_ref().unwrap_or(&self.messages),
            context,
            disclosure,
            outbox.is_some() && !read_only,
        );
        if self.working && !read_only {
            rows.push(Line::BotTyping);
        }
        rows
    }
}

impl TranscriptPane {
    pub fn set_bot_state(&mut self, state: BotState, cx: &mut Context<Self>) {
        if state != BotState::Loading {
            self.set_bot_conversation(state.conversation(), cx);
        }
        if self.update_bot_cache(state, cx) {
            cx.notify();
        }
        let read_only = !state.writable();
        let Some(conversation) = &mut self.conversation else {
            return;
        };
        if conversation.read_only == read_only {
            return;
        }
        conversation.read_only = read_only;
        self.reset_selection(cx);
        self.project(cx);
        self.list.remeasure();
    }

    pub(crate) fn bot_read_only(&self) -> bool {
        self.conversation
            .as_ref()
            .is_some_and(|conversation| conversation.read_only)
    }

    pub(crate) fn interactive(&self) -> bool {
        self.host.is_some() && !self.bot_read_only()
    }

    pub fn new_bot(
        client: Client,
        session_id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(
            client,
            session_id,
            Source::BotConversation { capture: false },
            window,
            cx,
        )
    }

    fn set_bot_conversation(&mut self, bot: bool, cx: &mut Context<Self>) {
        if self.subagent.is_some()
            || self.bot_thread.is_reader()
            || (self.feed.is_some() && self.conversation.is_some() == bot)
        {
            return;
        }
        if let Some(host) = &mut self.host {
            host.bot = bot;
        }
        if let Some(mut previous) = self.conversation.take() {
            previous.typing.release(cx);
        }
        let switching = self.feed.is_some();
        if switching {
            self.forget_snapshot(Revocation::Chat, cx);
        }
        let kind = if bot { Kind::Bot } else { Kind::Chat };
        let capture = self.host.is_some() && self.open_snapshot_cache(kind, cx);
        let source = if bot {
            self.conversation = Some(Conversation::new(&self.client, &self.session_id, cx));
            Source::BotConversation { capture }
        } else {
            Source::Chat { capture }
        };
        self.feed = Some(source.subscribe(&self.client, &self.session_id, cx));
        self.bot_thread = bot_thread::Page::Conversation;
        self.pending.clear();
        self.errors.clear();
        self.connection = None;
        self.ready = false;
        if switching || bot {
            self.tool_reveal = None;
        }
        if switching {
            self.quote = Default::default();
        }
        self.history = History {
            questions: self.history.questions.clone(),
            ..History::default()
        };
        self.ticker = None;
        self.disclosure = Disclosure::default();
        self.list.set_follow_mode(FollowMode::Tail);
        self.project(cx);
    }

    pub(crate) fn visible_history(&self) -> &History {
        self.conversation
            .as_ref()
            .map_or(&self.history, |conversation| &conversation.log.messages)
    }
}
