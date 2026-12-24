use super::{
    Desk,
    palette::{Catalog, Entry, Target},
};
use crate::{
    desk::fleet::{PeerAction, PeerTarget},
    picker::{Choice, Glyph},
};
use desktop_core::navigation::{Session, Workspace};
use gpui::App;
use gpui_kit_assets::IconName;
use std::collections::HashMap;

impl Desk {
    pub(super) fn palette_destinations(&self, catalog: &mut Catalog, cx: &App) {
        let include_machine = self.client.is_remote() || !self.peers.is_empty();
        let bots = self.bot_sidebar.read(cx).destinations().map(|bot| {
            let choice = Choice::new(bot.name, Glyph::Bot)
                .details(include_machine.then_some(bot.machine_name));
            (
                choice,
                Target::Bot {
                    machine: bot.machine_id.into(),
                    connection: bot.connection,
                    session: bot.session_id.into(),
                },
            )
        });
        catalog.section("Go to Bot", bots);
        let mut workspaces = self.workspace_entries(None);
        for peer in &self.peers {
            let Some(other) = peer.desk.upgrade() else {
                continue;
            };
            let desk = other.read(cx);
            if !desk.loading
                && desk.offline.is_none()
                && desk.client.connection_id() == peer.connection
            {
                workspaces.extend(desk.workspace_entries(Some(peer.connection)));
            }
        }
        catalog.section("Go to Workspace", workspaces);
    }

    fn workspace_entries(&self, peer: Option<desktop_core::ConnectionId>) -> Vec<Entry> {
        let projects: HashMap<_, _> = self
            .nav
            .projects
            .iter()
            .map(|p| (p.id.to_ascii_lowercase(), p.name.as_str()))
            .collect();
        let sessions: HashMap<_, _> = self
            .nav
            .sessions
            .iter()
            .map(|s| (s.id.to_ascii_lowercase(), s))
            .collect();
        let machine = self
            .client
            .is_remote()
            .then_some(self.machine.name.as_str());
        self.palette_workspaces()
            .into_iter()
            .map(|ws| {
                let project = projects.get(&ws.project_id.to_ascii_lowercase()).copied();
                let session = ws
                    .main_session_id
                    .as_ref()
                    .and_then(|id| sessions.get(&id.to_ascii_lowercase()).copied());
                let title = workspace_title(ws);
                let choice = Choice::new(title, workspace_glyph(session)).details(
                    [project, machine]
                        .into_iter()
                        .flatten()
                        .filter(|name| *name != title),
                );
                let target = match peer {
                    Some(connection) => Target::Peer(PeerTarget {
                        connection,
                        action: PeerAction::Workspace(ws.id.clone()),
                    }),
                    None => Target::Workspace(ws.id.clone()),
                };
                (choice, target)
            })
            .collect()
    }
}

pub(super) fn workspace_title(ws: &Workspace) -> &str {
    if ws.name.is_empty() {
        "Workspace"
    } else {
        &ws.name
    }
}

pub(super) fn quiet(session: Option<&Session>) -> bool {
    session.is_some_and(|s| {
        !s.is_detached && s.created_by_agent_id.is_some() && s.created_by_agent_machine_id.is_some()
    })
}

fn workspace_glyph(session: Option<&Session>) -> Glyph {
    let Some(chat) = session else {
        return IconName::Grid2x2.into();
    };
    let alerts = !quiet(session);
    match chat.sidebar_state.as_str() {
        state if alerts && (chat.has_unread_error || state == "errored") => Glyph::Error,
        "waitingForUser" if alerts => Glyph::Waiting,
        "inProgress" => Glyph::Working,
        state if alerts && (chat.unread_count > 0 || state == "unread") => Glyph::Unread,
        _ => Glyph::Harness(chat.harness_id.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn session(id: &str, state: &str) -> Session {
        serde_json::from_value(json!({
            "id":format!("chat-{id}"),"title":id,"harnessId":"assistant",
            "projectId":"app", "sidebarState":state, "createdAt":"2026-01-01"
        }))
        .unwrap()
    }

    #[test]
    fn quiet_children_suppress_badges_but_still_show_work_in_progress() {
        let mut chat = session("child", "inProgress");
        chat.has_unread_error = true;
        assert!(matches!(workspace_glyph(Some(&chat)), Glyph::Error));
        chat.created_by_agent_id = Some("parent".into());
        chat.created_by_agent_machine_id = Some("desk".into());
        assert!(matches!(workspace_glyph(Some(&chat)), Glyph::Working));
        chat.sidebar_state = "waitingForUser".into();
        assert!(matches!(workspace_glyph(Some(&chat)), Glyph::Harness(id) if id == "assistant"));
        chat.is_detached = true;
        chat.has_unread_error = false;
        assert!(matches!(workspace_glyph(Some(&chat)), Glyph::Waiting));
    }
}
