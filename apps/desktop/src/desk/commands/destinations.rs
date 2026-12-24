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
        catalog.section("Go to Workspace", self.workspace_entries(cx));
    }

    fn workspace_entries(&self, cx: &App) -> Vec<Entry> {
        let mut projects = HashMap::new();
        let mut sessions = HashMap::new();
        let mut machines = HashMap::new();
        for desk in self.sidebar_desks(cx) {
            let server = desk.machine.id.as_str();
            machines.insert(server, desk);
            projects.extend(
                desk.nav
                    .projects
                    .iter()
                    .map(|p| ((server, p.id.to_ascii_lowercase()), p.name.as_str())),
            );
            sessions.extend(
                desk.nav
                    .sessions
                    .iter()
                    .map(|s| ((server, s.id.to_ascii_lowercase()), s)),
            );
        }
        self.palette_workspaces(cx)
            .into_iter()
            .map(|ws| {
                let server = ws.server_id.as_str();
                let desk = machines[server];
                let machine = (machines.len() > 1 || desk.client.is_remote())
                    .then_some(desk.machine.name.as_str());
                let project = projects
                    .get(&(server, ws.project_id.to_ascii_lowercase()))
                    .copied();
                let session = ws
                    .main_session_id
                    .as_ref()
                    .and_then(|id| sessions.get(&(server, id.to_ascii_lowercase())).copied());
                let title = workspace_title(ws);
                let choice = Choice::new(title, workspace_glyph(session)).details(
                    [project, machine]
                        .into_iter()
                        .flatten()
                        .filter(|name| *name != title),
                );
                let target = if self.machine.id == server {
                    Target::Workspace(ws.id.clone())
                } else {
                    Target::Peer(PeerTarget {
                        connection: desk.client.connection_id(),
                        action: PeerAction::Workspace(ws.id.clone()),
                    })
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
