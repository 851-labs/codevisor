mod contract;
mod feed;
mod history;
mod live;
mod recent;
mod view;

pub(crate) use contract::{Details, is_voice};
pub(crate) use feed::run;
pub(crate) use recent::{Recent, Saved};

use crate::{
    OpenDocument, OpenMarkdownLink, TranscriptEvent, TranscriptPane, feed::Source, media::valid_id,
};
use desktop_core::Client;
use gpui::{AppContext, Context, Entity, EventEmitter, Window};
use std::sync::Arc;
use view::Header;

pub(crate) struct Back;
impl EventEmitter<Back> for TranscriptPane {}

pub(crate) enum Page {
    Conversation,
    Open(Entity<TranscriptPane>),
    Reader(Option<Box<Header>>),
}

impl Page {
    pub fn new(source: &Source) -> Self {
        match source {
            Source::BotThread(..) => Self::Reader(None),
            _ => Self::Conversation,
        }
    }

    pub fn viewer(&self) -> Option<&Entity<TranscriptPane>> {
        match self {
            Self::Open(viewer) => Some(viewer),
            _ => None,
        }
    }

    pub fn is_reader(&self) -> bool {
        matches!(self, Self::Reader(_))
    }

    pub fn install(
        &mut self,
        details: Arc<Details>,
        client: &Client,
        cx: &mut Context<TranscriptPane>,
    ) {
        if let Self::Reader(header) = self {
            Header::install(header, details, client, cx);
        }
    }
}

impl TranscriptPane {
    pub fn has_open_bot_thread(&self) -> bool {
        self.bot_thread.viewer().is_some()
    }

    pub fn focus_bot_thread(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(viewer) = self.bot_thread.viewer() else {
            return false;
        };
        let focus = viewer.read(cx).focus.clone();
        if !focus.contains_focused(window, cx) {
            focus.focus(window, cx);
        }
        true
    }

    pub fn close_bot_thread(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(viewer) = self.bot_thread.viewer() else {
            return false;
        };
        let reader = viewer.read(cx);
        if reader.ready
            && let Page::Reader(Some(header)) = &reader.bot_thread
            && let Some(conversation) = &mut self.conversation
        {
            conversation
                .recent
                .remember(header.details.clone(), &reader.history);
        }
        if reader.focus.contains_focused(window, cx) {
            gpui_base::TextSelection::clear(window, cx);
        }
        self.bot_thread = Page::Conversation;
        self.focus.focus(window, cx);
        cx.notify();
        true
    }

    pub(crate) fn open_bot_thread(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.host.as_ref().is_some_and(|host| host.bot)
            || self.has_open_bot_thread()
            || !valid_id(id)
        {
            return;
        }
        self.clear_transcript_selection(window, cx);
        let saved = self
            .conversation
            .as_mut()
            .and_then(|conversation| conversation.recent.take(id));
        let viewer = cx.new(|cx| {
            Self::open(
                self.client.clone(),
                self.session_id.clone(),
                Source::BotThread(id.into(), saved),
                window,
                cx,
            )
        });
        Self::watch_thread(&viewer, window, cx);
        self.bot_thread = Page::Open(viewer);
        self.focus_bot_thread(window, cx);
        cx.notify();
    }

    fn watch_thread(viewer: &Entity<Self>, window: &Window, cx: &mut Context<Self>) {
        cx.subscribe_in(viewer, window, |pane, viewer, _: &Back, window, cx| {
            if pane.bot_thread.viewer() == Some(viewer) {
                pane.close_bot_thread(window, cx);
            }
        })
        .detach();
        cx.subscribe(viewer, |pane, viewer, link: &OpenMarkdownLink, cx| {
            if pane.bot_thread.viewer() == Some(&viewer) {
                cx.emit(link.clone());
            }
        })
        .detach();
        cx.subscribe(viewer, |pane, viewer, target: &OpenDocument, cx| {
            if pane.bot_thread.viewer() == Some(&viewer) {
                cx.emit(target.clone());
            }
        })
        .detach();
        cx.subscribe(viewer, |pane, viewer, event: &TranscriptEvent, cx| {
            if pane.bot_thread.viewer() == Some(&viewer)
                && let TranscriptEvent::OpenFile(_) = event
            {
                cx.emit(event.clone());
            }
        })
        .detach();
    }
}
