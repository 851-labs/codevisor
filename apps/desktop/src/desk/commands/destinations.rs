use super::{
    Desk,
    palette::{Catalog, Entry, Target},
};
use crate::{
    desk::{
        fleet::{PeerAction, PeerTarget},
        pending::PendingRow,
        sidebar::activity::{ActivityIndex, WorkspaceActivity},
    },
    picker::{Choice, Glyph},
};
use desktop_core::{
    ConnectionId,
    navigation::{Session, Workspace},
};
use gpui::{App, Context};
use gpui_kit_assets::IconName;
use std::collections::{HashMap, HashSet};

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
    }

    pub(in crate::desk::commands) fn workspace_destinations(
        &self,
        catalog: &mut Catalog,
        cx: &App,
    ) {
        catalog.section("Go to Workspace", self.workspace_entries(cx));
        catalog.section(
            "Disconnected Workspaces",
            self.workspace_offers.iter().flat_map(|offer| {
                offer.requests().map(|request| {
                    let row = request.row();
                    let state = offer.status();
                    let choice = Choice::new(&row.title, IconName::Network)
                        .details([offer.machine.as_str(), row.project_name.as_str()])
                        .status(state);
                    (choice, Target::Reconnect(request))
                })
            }),
        );
    }

    pub(in crate::desk) fn refresh_palette_workspaces(&self, cx: &mut Context<Self>) {
        if let Some(picker) = self
            .overlay
            .as_ref()
            .and_then(crate::overlay::Overlay::palette_picker)
        {
            picker.update(cx, |_, cx| cx.emit(crate::picker::RefreshWorkspaces));
        }
    }

    pub(in crate::desk) fn refresh_palette_activity(&self, cx: &mut Context<Self>) {
        let Some(picker) = self
            .overlay
            .as_ref()
            .and_then(crate::overlay::Overlay::palette_picker)
        else {
            return;
        };
        picker.update(cx, |picker, cx| {
            let activity = self.workspace_activity(cx);
            let changed = picker.refresh_workspaces(|owner, id| {
                workspace_glyph(
                    activity
                        .get(&(owner, id))
                        .copied()
                        .unwrap_or(WorkspaceActivity::Empty),
                )
            });
            if changed {
                cx.notify();
            }
        });
    }

    fn workspace_activity<'a>(
        &'a self,
        cx: &'a App,
    ) -> HashMap<(ConnectionId, &'a str), WorkspaceActivity<'a>> {
        let desks: HashMap<_, _> = self
            .sidebar_desks(cx)
            .map(|desk| {
                (
                    desk.machine.id.as_str(),
                    (desk, ActivityIndex::new(&desk.nav)),
                )
            })
            .collect();
        let mut activity = HashMap::new();
        for (desk, index) in desks.values() {
            for ws in desk.nav.workspaces.iter().filter(|ws| !ws.is_archived) {
                let state = index.for_workspace(desk, ws, |owner, connection, id| {
                    let (peer, index) = desks.get(owner)?;
                    if peer.client.connection_id() != connection {
                        return None;
                    }
                    index.session(owner, id)
                });
                activity.insert((desk.client.connection_id(), ws.id.as_str()), state);
            }
        }
        activity
    }

    fn workspace_entries(&self, cx: &App) -> Vec<Entry> {
        let mut projects = HashMap::new();
        let activities = self.workspace_activity(cx);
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
        }
        let machine_name = |server: &str| {
            let desk = machines.get(server)?;
            (machines.len() > 1 || desk.client.is_remote()).then_some(desk.machine.name.as_str())
        };
        let project_name =
            |server: &str, id: &str| projects.get(&(server, id.to_ascii_lowercase())).copied();
        let pending = self.pending_rows(cx);
        let launches = pending.iter().map(|row| {
            let project = row
                .project_name
                .as_deref()
                .or_else(|| project_name(&row.server, row.project.as_deref()?));
            pending_entry(row, project, machine_name(&row.server))
        });
        let workspaces = uncovered_workspaces(self.palette_workspaces(cx), &pending)
            .into_iter()
            .map(|ws| {
                let server = ws.server_id.as_str();
                let desk = machines[server];
                let machine = machine_name(server);
                let project = project_name(server, &ws.project_id);
                let connection = desk.client.connection_id();
                let activity = activities
                    .get(&(connection, ws.id.as_str()))
                    .copied()
                    .unwrap_or(WorkspaceActivity::Empty);
                let title = workspace_title(ws);
                let choice = Choice::new(title, workspace_glyph(activity))
                    .workspace(connection, &ws.id)
                    .details(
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
            });
        launches.chain(workspaces).collect()
    }
}

fn pending_entry(row: &PendingRow, project: Option<&str>, machine: Option<&str>) -> Entry {
    let glyph = if row.busy {
        Glyph::Working
    } else {
        IconName::RefreshCw.into()
    };
    let choice = Choice::new(&row.title, glyph)
        .details([project, machine, Some(row.status)].into_iter().flatten());
    (
        choice,
        Target::Pending {
            owner: row.owner,
            id: row.id,
        },
    )
}

fn uncovered_workspaces<'a>(
    mut workspaces: Vec<&'a Workspace>,
    pending: &[PendingRow],
) -> Vec<&'a Workspace> {
    let covered: HashSet<_> = pending
        .iter()
        .filter_map(|row| {
            Some((
                row.server.as_str(),
                row.workspace.as_ref()?.to_ascii_lowercase(),
            ))
        })
        .collect();
    if !covered.is_empty() {
        workspaces
            .retain(|ws| !covered.contains(&(ws.server_id.as_str(), ws.id.to_ascii_lowercase())));
    }
    workspaces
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

fn workspace_glyph(activity: WorkspaceActivity<'_>) -> Glyph {
    let chat = match activity {
        WorkspaceActivity::Chat(session) => session,
        WorkspaceActivity::WorkingTerminal => return Glyph::Working,
        WorkspaceActivity::Empty => return IconName::Grid2x2.into(),
    };
    let alerts = !quiet(Some(chat));
    match chat.display_state() {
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
    use uuid::Uuid;

    fn workspace(server: &str, id: &str) -> Workspace {
        serde_json::from_value(json!({
            "id":id, "serverId":server, "name":"Same title", "projectId":"app",
            "handle":"app", "isArchived":false, "createdAt":"2026-01-01"
        }))
        .unwrap()
    }

    #[test]
    fn a_pending_launch_only_replaces_its_confirmed_workspace_on_the_destination_server() {
        let owner = desktop_core::Client::new("http://127.0.0.1", None)
            .unwrap()
            .connection_id();
        let id = Uuid::from_u128(7);
        let mut pending = PendingRow {
            id,
            owner,
            server: "runner".into(),
            workspace: None,
            project: Some("app".into()),
            project_name: Some("App".into()),
            title: "Same title".into(),
            status: "Starting chat…",
            busy: true,
            selected: false,
        };
        let local = workspace("source", "chat");
        let remote = workspace("runner", "CHAT");
        let other = workspace("runner", &id.to_string());
        let workspaces = vec![&local, &remote, &other];
        let all = uncovered_workspaces(workspaces.clone(), std::slice::from_ref(&pending));
        assert_eq!(all.len(), 3);

        pending.workspace = Some("chat".into());
        let (_, target) = pending_entry(&pending, Some("App"), Some("Runner"));
        assert!(
            matches!(target, Target::Pending { owner: connection, id: launch } if connection == owner && launch == id)
        );
        let remaining = uncovered_workspaces(workspaces, &[pending]);
        assert_eq!(
            remaining
                .iter()
                .map(|ws| (ws.server_id.as_str(), ws.id.as_str()))
                .collect::<Vec<_>>(),
            [("source", "chat"), ("runner", other.id.as_str())]
        );
    }

    fn session(id: &str, state: &str) -> Session {
        serde_json::from_value(json!({
            "id":format!("chat-{id}"),"title":id,"harnessId":"assistant",
            "projectId":"app", "sidebarState":state, "createdAt":"2026-01-01"
        }))
        .unwrap()
    }

    #[test]
    fn chatless_workspaces_in_search_follow_terminal_work_but_never_gain_an_unread_badge() {
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::WorkingTerminal),
            Glyph::Working
        ));
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Empty),
            Glyph::Symbol(IconName::Grid2x2)
        ));
    }

    #[test]
    fn paused_chat_search_keeps_attention_without_claiming_work() {
        let mut chat = session("sandbox", "inProgress");
        chat.sandbox_suspended = true;
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Harness(_)
        ));
        chat.unread_count = 1;
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Unread
        ));
        chat.action_required = true;
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Waiting
        ));
        chat.sandbox_suspended = false;
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Working
        ));
    }

    #[test]
    fn quiet_children_suppress_badges_but_still_show_work_in_progress() {
        let mut chat = session("child", "inProgress");
        chat.has_unread_error = true;
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Error
        ));
        chat.created_by_agent_id = Some("parent".into());
        chat.created_by_agent_machine_id = Some("desk".into());
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Working
        ));
        chat.sidebar_state = "waitingForUser".into();
        assert!(
            matches!(workspace_glyph(WorkspaceActivity::Chat(&chat)), Glyph::Harness(id) if id == "assistant")
        );
        chat.is_detached = true;
        chat.has_unread_error = false;
        assert!(matches!(
            workspace_glyph(WorkspaceActivity::Chat(&chat)),
            Glyph::Waiting
        ));
    }
}
