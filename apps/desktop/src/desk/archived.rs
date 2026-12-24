use super::Desk;
use desktop_core::navigation::Pane;
use desktop_transcript::TranscriptPane;
use desktop_ui::{column, muted};
use gpui::{AnyElement, Context, Entity, FontWeight, Window, div, prelude::*, px};

pub(super) struct Archive {
    id: String,
    connection: desktop_core::ConnectionId,
    pub transcript: Entity<TranscriptPane>,
}

impl Desk {
    pub(super) fn archived(&self) -> bool {
        self.workspace().is_some_and(|ws| ws.is_archived)
    }

    pub(super) fn show_archive(&mut self, focus: bool, w: &mut Window, cx: &mut Context<Self>) {
        for pane in self.views.values() {
            pane.set_visible(false, cx);
        }
        if let Some(ws) = self.workspace() {
            w.set_window_title(&ws.name);
        }
        let session = self
            .current()
            .and_then(|pane| self.chat_owner(pane, cx))
            .filter(|(_, session)| {
                session
                    .agent_session_id
                    .as_deref()
                    .is_some_and(|id| !id.is_empty())
            });
        let key = session
            .as_ref()
            .map(|(client, session)| (client.connection_id(), &session.id));
        if key != self.archived_chat.as_ref().map(|a| (a.connection, &a.id)) {
            self.archived_chat = session.map(|(client, session)| Archive {
                connection: client.connection_id(),
                id: session.id.clone(),
                transcript: cx.new(|cx| TranscriptPane::new(client, session.id, w, cx)),
            });
        }
        if focus && self.overlay.is_none() {
            self.focus.focus(w, cx);
        }
        cx.notify();
    }

    pub(super) fn archive_view(&self, cx: &Context<Self>) -> AnyElement {
        if let Some(chat) = &self.archived_chat {
            return chat.transcript.clone().into_any_element();
        }
        let (name, message) = archive_placeholder(self.current());
        column()
            .items_center()
            .justify_center()
            .size_full()
            .gap_2()
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(16.))
                    .child(name.to_owned()),
            )
            .child(muted(message, cx))
            .into_any_element()
    }
}

fn archive_placeholder(pane: Option<&Pane>) -> (&str, &'static str) {
    match pane.map(|p| p.pane_type.as_str()) {
        None => (
            "No Tabs",
            "This workspace had no tabs open when it was archived.",
        ),
        Some("chat") => ("No Chat History", "This chat has nothing to show."),
        Some("terminal") => (
            "Terminal Ended",
            "This terminal ended when the workspace was archived.",
        ),
        Some("new-tab") => ("Empty Tab", "Nothing was open in this tab."),
        _ => (
            pane.map_or("Tab", Pane::display_title),
            "Restore the workspace to open this tab.",
        ),
    }
}
