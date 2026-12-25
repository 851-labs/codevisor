use super::Desk;
use desktop_core::navigation::{Pane, Workspace};
use desktop_transcript::TranscriptPane;
use desktop_ui::{column, muted};
use gpui::{AnyElement, App, Context, Entity, FontWeight, Window, div, prelude::*, px};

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
        self.sync_archive_chat(w, cx);
        if focus && self.overlay.is_none() {
            self.focus.focus(w, cx);
        }
        cx.notify();
    }

    fn can_read_archive(&self, cx: &App) -> bool {
        self.workspace().is_some_and(|ws| {
            self.nav.project(&ws.project_id).is_some_and(|p| !p.is_bot)
                || self.archived_helper_bot(ws, cx).is_some()
        })
    }

    pub(super) fn sync_archive_chat(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let session = self
            .current()
            .filter(|_| self.can_read_archive(cx))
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
                transcript: cx.new(|cx| TranscriptPane::archived(client, session.id, w, cx)),
            });
        }
    }

    pub(super) fn archive_view(&self, cx: &Context<Self>) -> AnyElement {
        if let Some(chat) = &self.archived_chat {
            return chat.transcript.clone().into_any_element();
        }
        let (name, message) = if self.can_read_archive(cx) {
            archive_placeholder(self.current())
        } else {
            (
                "Archive unavailable",
                "Reconnect to this machine to verify the workspace owner.",
            )
        };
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

#[cfg(test)]
pub(super) fn archived_helper() -> desktop_core::navigation::Navigation {
    serde_json::from_value(serde_json::json!({
        "eventCursor":3,
        "projects":[{"id":"project","name":"Cedar","locations":[],"isBot":true}],
        "workspaces":[
            {"id":"home","serverId":"home","projectId":"project","name":"Cedar",
             "mainSessionId":"primary","handle":"cedar","createdAt":"now","isArchived":false},
            {"id":"workspace","serverId":"home","projectId":"project","name":"Tests",
             "mainSessionId":"session","handle":"tests","createdAt":"now","isArchived":true}
        ],
        "sessions":[
            {"id":"primary","workspaceId":"home","serverId":"home","projectId":"project",
             "harnessId":"codex","title":"Cedar","createdAt":"now"},
            {"id":"session","workspaceId":"workspace","serverId":"home","projectId":"project",
             "harnessId":"codex","title":"Tests","createdAt":"now","isArchived":true,
             "createdByAgentId":"primary","createdByAgentMachineId":"home"}
        ],
        "panes":[{"id":"main","workspaceId":"workspace","providerId":"codevisor","paneType":"chat",
            "title":"Tests","resourceKind":"session","resourceId":"session","revision":1,"createdAt":"now"}],
        "checkouts":[]
    })).unwrap()
}

pub(super) fn restored_helper<'a>(before: &'a Workspace, after: &Workspace) -> Option<&'a str> {
    (before.is_archived
        && !after.is_archived
        && before.id == after.id
        && before.server_id == after.server_id
        && before.project_id == after.project_id
        && before.created_at == after.created_at
        && before.main_session_id == after.main_session_id)
        .then_some(before.main_session_id.as_deref()?)
}

#[test]
fn reopened_helpers_require_the_same_primary_chat_and_workspace() {
    let before = archived_helper().workspaces.remove(1);
    let mut current = before.clone();
    assert_eq!(restored_helper(&before, &current), None);
    current.is_archived = false;
    assert_eq!(restored_helper(&before, &current), Some("session"));
    for field in [
        |w: &mut Workspace| w.id.clear(),
        |w: &mut Workspace| w.server_id.clear(),
        |w: &mut Workspace| w.project_id.clear(),
        |w: &mut Workspace| w.created_at.clear(),
        |w: &mut Workspace| w.main_session_id = None,
    ] {
        let mut changed = current.clone();
        field(&mut changed);
        assert_eq!(restored_helper(&before, &changed), None);
    }
}
