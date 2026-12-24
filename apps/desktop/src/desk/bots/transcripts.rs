use crate::desk::{
    Content, Desk,
    secondary::{Body, Lease, Secondary},
};
use desktop_core::navigation::Navigation;
use desktop_inspector::BotTranscriptEvent;
use desktop_transcript::{OpenDocument, OpenMarkdownLink, TranscriptEvent, TranscriptPane};
use gpui::{AnyWindowHandle, App, Context, Entity, WeakEntity, Window, prelude::*};
use std::collections::HashMap;

struct Viewer {
    workspace: String,
    owner: BotTranscriptEvent,
    lease: Entity<Lease>,
}

#[derive(Default)]
pub(in crate::desk) struct Transcripts(HashMap<String, Viewer>);

impl Transcripts {
    pub(in crate::desk) fn clear(&mut self) {
        self.0.clear();
    }

    pub(in crate::desk) fn retain(&mut self, machine: &str, nav: &Navigation) {
        self.0.retain(|_, viewer| {
            viewer
                .owner
                .matches_workspace(machine, nav, &viewer.workspace)
        });
    }
}

impl Desk {
    pub(in crate::desk) fn show_bot_transcript(
        &mut self,
        event: &BotTranscriptEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = self.workspace() else {
            return;
        };
        if !self.visible
            || self.modal_open()
            || self.offline.is_some()
            || !self.features.read(cx).developer_mode()
            || !event.matches_workspace(&self.machine.id, &self.nav, &ws.id)
        {
            return;
        }
        if let Some(previous) = self.transcripts.0.get(&event.session_id) {
            if let Some(window) = previous.lease.read(cx).handle() {
                let _ = window.update(cx, |_, window, _| window.activate_window());
            }
            return;
        }
        let workspace = ws.id.clone();
        let title = format!("{} – Full Transcript", ws.name);
        let client = self.client.clone();
        let viewer = Source {
            opener: window.window_handle(),
            desk: cx.weak_entity(),
            session: event.session_id.clone(),
        };
        let key = event.session_id.clone();
        let lease = Lease::open(
            title,
            (760., 820.),
            window,
            cx,
            move |window, cx| {
                let view =
                    cx.new(|cx| TranscriptPane::new(client, viewer.session.clone(), window, cx));
                viewer.watch(&view, cx);
                Body::Transcript(view)
            },
            move |desk, closed, _, cx| {
                desk.transcripts.0.remove(&key);
                if !closed {
                    desk.notice = Some("Couldn’t open the bot transcript.".into());
                    cx.notify();
                }
            },
        );
        self.transcripts.0.insert(
            event.session_id.clone(),
            Viewer {
                workspace,
                owner: event.clone(),
                lease,
            },
        );
    }
}

#[derive(Clone)]
struct Source {
    opener: AnyWindowHandle,
    desk: WeakEntity<Desk>,
    session: String,
}

impl Source {
    fn watch(self, view: &Entity<TranscriptPane>, cx: &mut Context<Secondary>) {
        let source = self.clone();
        cx.subscribe(view, move |_, _, doc: &OpenDocument, cx| {
            source.document(doc, cx)
        })
        .detach();
        cx.subscribe(view, move |_, _, event: &TranscriptEvent, cx| match event {
            TranscriptEvent::OpenFile(path) => self.document(
                &OpenDocument {
                    path: path.clone(),
                    line: None,
                },
                cx,
            ),
            TranscriptEvent::Quote(text) => self.show_owner(cx, |desk, window, cx| {
                desk.pick_session(&self.session, window, cx);
                if let Some(Content::Chat(id, chat)) =
                    desk.current().and_then(|pane| desk.views.get(&pane.id))
                    && id == &self.session
                {
                    chat.update(cx, |chat, cx| chat.insert(text.clone(), window, cx));
                }
            }),
            TranscriptEvent::RefreshSession => {}
        })
        .detach();
        cx.subscribe(view, |_, _, link: &OpenMarkdownLink, cx| {
            if desktop_browser::BrowserLink::parse(&link.url).is_some() {
                cx.open_url(&link.url);
            }
        })
        .detach();
    }

    fn document(&self, doc: &OpenDocument, cx: &mut App) {
        self.show_owner(cx, |desk, window, cx| {
            desk.preview_owned_document(&self.session, doc, window, cx)
        });
    }

    fn show_owner(
        &self,
        cx: &mut App,
        action: impl FnOnce(&mut Desk, &mut Window, &mut Context<Desk>),
    ) {
        let _ = self.opener.update(cx, |_, window, cx| {
            let _ = self.desk.update(cx, |desk, cx| {
                if desk.visible
                    && !desk.modal_open()
                    && desk.transcripts.0.contains_key(&self.session)
                {
                    window.activate_window();
                    action(desk, window, cx);
                }
            });
        });
    }
}
