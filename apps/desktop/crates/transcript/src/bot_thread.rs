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
    Reader {
        header: Option<Box<Header>>,
        in_toolbar: bool,
    },
}

impl Page {
    pub fn new(source: &Source) -> Self {
        match source {
            Source::BotThread(..) => Self::Reader {
                header: None,
                in_toolbar: false,
            },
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
        matches!(self, Self::Reader { .. })
    }

    pub fn install(
        &mut self,
        details: Arc<Details>,
        client: &Client,
        cx: &mut Context<TranscriptPane>,
    ) {
        if let Self::Reader { header, .. } = self {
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
            && let Page::Reader {
                header: Some(header),
                ..
            } = &reader.bot_thread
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

#[cfg(all(test, feature = "ui-frames"))]
mod frame_tests {
    use super::{
        contract::{Bot, Details},
        history::Log,
    };
    use crate::{
        TranscriptPane,
        api::Item,
        feed::Update,
        model::{History, Turn},
    };
    use desktop_core::Client;
    use gpui::{App, TestAppContext, Window};
    use serde_json::{from_value, json};
    use std::{cell::OnceCell, sync::Arc};

    const THREAD: &str = "7267a7f6-83cf-485b-b134-e5c41b88da77";
    const SESSION: &str = "aa7a394c-fe11-49c9-85c2-02d426d269fe";

    fn worktree() -> Client {
        let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
        client.bind_local(&from_value(json!({
            "id":"desk", "machineId":"install", "name":"Studio", "version":"1", "platform":"linux"
        })).unwrap()).unwrap();
        client
    }

    fn conversation(session: &str, other_event: &str) -> Update {
        let marker = Item {
            id: "marker".into(),
            session_id: session.into(),
            role: "user".into(),
            origin: Some("event".into()),
            text: format!(
                r#"<codevisor-event type="thread.message" threadId="{THREAD}">Hi</codevisor-event>
                <codevisor-event type="{other_event}">Update</codevisor-event>"#
            ),
            ..Item::default()
        };
        let history = History {
            turns: vec![Arc::new(Turn::new(marker))],
            ..History::default()
        };
        Update::Conversation(history, Box::default(), None)
    }

    fn thread() -> (Arc<Details>, History) {
        let bot: Bot = from_value(json!({
            "id":"guide", "sessionId":SESSION, "serverId":"desk", "name":"Guide"
        }))
        .unwrap();
        let owner = json!({"botId":"guide","agentId":SESSION,"machineId":"desk","name":"Guide"});
        let peer = json!({"agentId":"worker","machineId":"peer","name":"Worker"});
        let participants = from_value(json!({
            "threadId":THREAD, "participants":[peer, owner]
        }))
        .unwrap();
        let details = Details::verified(&bot, &[], participants).unwrap();
        let page = from_value(json!({
            "messages":[{
                "id":"message", "threadId":THREAD, "sequence":1, "from":peer,
                "text":"Hello", "createdAt":"2026-01-01T00:00:00Z"
            }],
            "hasMore":false
        }))
        .unwrap();
        let mut log = Log::default();
        log.merge(&details, page, None).unwrap();
        (Arc::new(details), log.history())
    }

    #[test]
    fn a_thread_frame_needs_a_retained_marker_and_the_same_visible_verified_reader() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let _guard = runtime.enter();
        let mut app = TestAppContext::single();
        app.update(|cx| {
            gpui_component::init(cx);
            let defaults = include_str!("../../../dimensions.json");
            cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
        });
        let (chat, cx) = app.add_window_view(|window, cx| {
            TranscriptPane::new_bot(worktree(), SESSION.into(), window, cx).with_interactions(
                cx.focus_handle(),
                |_, _, _| None,
                |_, _, _| {},
            )
        });
        let reader = OnceCell::new();
        let prepare = |window: &mut Window, cx: &mut App| {
            chat.update(cx, |pane, cx| {
                pane.prepare_bot_thread_frame(SESSION, "guide", THREAD, &reader, window, cx)
            })
        };
        let viewer = cx.update(|window, cx| {
            assert!(!prepare(window, cx).unwrap());
            for update in [
                conversation("another-session", "session.turn_ended"),
                conversation(SESSION, "plugin.event"),
            ] {
                chat.update(cx, |pane, cx| pane.receive(update, cx));
                assert!(
                    prepare(window, cx)
                        .unwrap_err()
                        .to_string()
                        .contains("Unknown --thread")
                );
                assert!(!chat.read(cx).has_open_bot_thread());
            }
            chat.update(cx, |pane, cx| {
                pane.receive(conversation(SESSION, "session.turn_ended"), cx)
            });
            window.draw(cx).clear(cx);
            assert!(!prepare(window, cx).unwrap());
            chat.read(cx).bot_thread.viewer().unwrap().clone()
        });

        let (details, history) = thread();
        cx.update(|window, cx| {
            assert!(!prepare(window, cx).unwrap());
            viewer.update(cx, |pane, cx| {
                pane.receive(Update::Thread(Some(details)), cx)
            });
            assert!(!prepare(window, cx).unwrap());
            viewer.update(cx, |pane, cx| pane.receive(Update::History(history), cx));
            window.refresh();
            window.draw(cx).clear(cx);
            assert!(prepare(window, cx).unwrap());
            for external in [true, true, false, true] {
                let height = chat.update(cx, |pane, cx| {
                    pane.present_thread_header(external, cx)
                        .map(|(_, height)| height)
                });
                assert_eq!(height, external.then_some(74.));
                let inline = viewer.update(cx, |pane, cx| pane.bot_thread.header(cx).is_some());
                assert_ne!(inline, external);
                assert_eq!(chat.read(cx).bot_thread.viewer(), Some(&viewer));
            }
            chat.update(cx, |pane, cx| {
                pane.receive(conversation(SESSION, "plugin.event"), cx)
            });
            assert!(prepare(window, cx).is_err());
            chat.update(cx, |pane, cx| {
                pane.receive(conversation(SESSION, "session.turn_ended"), cx)
            });
            viewer.update(cx, |pane, cx| pane.receive(Update::Thread(None), cx));
        });
        cx.run_until_parked();
        cx.update(|window, cx| {
            assert!(!chat.read(cx).has_open_bot_thread());
            assert!(
                prepare(window, cx)
                    .unwrap_err()
                    .to_string()
                    .contains("unavailable")
            );
            assert!(!chat.read(cx).has_open_bot_thread());
        });
    }
}
