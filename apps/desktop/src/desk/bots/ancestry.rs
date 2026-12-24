use crate::desk::Desk;
use desktop_core::navigation::{Navigation, Session, Workspace};
use gpui::App;
use std::collections::HashSet;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(in crate::desk) struct Page {
    pub server: String,
    pub session: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(in crate::desk) struct BotPath {
    pub home: Page,
    pub workspace: String,
    pub agents: Vec<Page>,
}

impl Desk {
    pub(in crate::desk) fn bot_path(
        &self,
        server: &str,
        session: &str,
        cx: &App,
    ) -> Option<BotPath> {
        let mut fleet = Vec::with_capacity(self.peers.len() + 1);
        if self.offline.is_none() {
            fleet.push((self.machine.id.as_str(), &self.nav));
        }
        for peer in &self.peers {
            let Some(entity) = peer.desk.upgrade() else {
                continue;
            };
            let desk = entity.read(cx);
            if desk.offline.is_none()
                && desk.client.connection_id() == peer.connection
                && desk.machine.id == peer.machine.id
            {
                fleet.push((desk.machine.id.as_str(), &desk.nav));
            }
        }
        resolve(&fleet, server, session)
    }
}

pub(in crate::desk) fn resolve(
    fleet: &[(&str, &Navigation)],
    server: &str,
    session: &str,
) -> Option<BotPath> {
    let mut next = (server, session);
    let mut seen = HashSet::new();
    let mut agents = Vec::new();

    loop {
        let (server, id) = next;
        let nav = navigation(fleet, server)?;
        let chat = nav.session(id)?;
        if chat.is_archived || chat.id.is_empty() || !seen.insert((server, chat.id.as_str())) {
            return None;
        }

        let link = page_link(nav, server, chat)?;
        let page = Page {
            server: server.to_owned(),
            session: chat.id.clone(),
        };
        match link {
            Link::Home(workspace) => {
                agents.reverse();
                return Some(BotPath {
                    home: page,
                    workspace: workspace.to_owned(),
                    agents,
                });
            }
            Link::Parent(machine, session) => {
                agents.push(page);
                next = (machine, session);
            }
        }
    }
}

fn navigation<'a>(fleet: &[(&str, &'a Navigation)], server: &str) -> Option<&'a Navigation> {
    let mut sources = fleet.iter().filter(|(machine, _)| *machine == server);
    let &(_, nav) = sources.next()?;
    (!server.is_empty() && sources.next().is_none()).then_some(nav)
}

enum Link<'a> {
    Home(&'a str),
    Parent(&'a str, &'a str),
}

fn page_link<'a>(nav: &'a Navigation, server: &str, chat: &'a Session) -> Option<Link<'a>> {
    let mut workspaces = nav.workspaces.iter().filter(|ws| assigned(ws, chat));
    if let Some(ws) = workspaces.next() {
        if workspaces.next().is_some() || !available(ws, server, chat) {
            return None;
        }
        if is_home(nav, ws, chat) {
            return Some(Link::Home(&ws.id));
        }
    }
    let (machine, session) = parent(chat)?;
    Some(Link::Parent(machine, session))
}

fn is_home(nav: &Navigation, ws: &Workspace, chat: &Session) -> bool {
    main_session(ws, chat)
        && ws.project_id.eq_ignore_ascii_case(&chat.project_id)
        && nav
            .project(&ws.project_id)
            .is_some_and(|project| project.is_bot)
}

fn main_session(ws: &Workspace, chat: &Session) -> bool {
    ws.main_session_id
        .as_deref()
        .is_some_and(|id| id.eq_ignore_ascii_case(&chat.id))
}

fn assigned(ws: &Workspace, chat: &Session) -> bool {
    main_session(ws, chat)
        || chat
            .workspace_id
            .as_deref()
            .is_some_and(|id| id.eq_ignore_ascii_case(&ws.id))
}

fn available(ws: &Workspace, server: &str, chat: &Session) -> bool {
    !ws.is_archived
        && ws.server_id == server
        && !ws.id.is_empty()
        && chat
            .workspace_id
            .as_deref()
            .is_none_or(|id| id.eq_ignore_ascii_case(&ws.id))
}

fn parent(chat: &Session) -> Option<(&str, &str)> {
    if chat.is_detached {
        return None;
    }
    chat.created_by_agent_machine_id
        .as_deref()
        .zip(chat.created_by_agent_id.as_deref())
        .or_else(|| {
            chat.forked_from_agent_machine_id
                .as_deref()
                .zip(chat.forked_from_agent_id.as_deref())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bot() -> Navigation {
        serde_json::from_value(json!({
            "eventCursor": 0, "panes": [], "checkouts": [],
            "projects": [{"id": "bot", "name": "Bot", "locations": [], "isBot": true}],
            "workspaces": [{
                "id": "Home", "serverId": "desk", "projectId": "bot", "mainSessionId": "ROOT",
                "name": "Bot", "handle": "bot", "createdAt": "", "isArchived": false
            }],
            "sessions": [{
                "id": "Root", "projectId": "BOT", "workspaceId": "home",
                "title": "Bot", "harnessId": "h", "createdAt": ""
            }]
        }))
        .unwrap()
    }

    fn agent(id: &str, machine: &str, creator: &str) -> Session {
        serde_json::from_value(json!({
            "id": id, "projectId": "app", "title": id, "harnessId": "h", "createdAt": "",
            "createdByAgentMachineId": machine, "createdByAgentId": creator
        }))
        .unwrap()
    }

    fn page(server: &str, session: &str) -> Page {
        Page {
            server: server.into(),
            session: session.into(),
        }
    }

    #[test]
    fn nested_remote_pages_preserve_machine_identity_and_order_before_projects_load() {
        let home = bot();
        let mut fork = agent("root", "desk", "missing");
        fork.created_by_agent_machine_id = None;
        fork.forked_from_agent_machine_id = Some("desk".into());
        fork.forked_from_agent_id = Some("root".into());
        let mut child = agent("Child", "remote", "ROOT");
        child.forked_from_agent_machine_id = Some("desk".into());
        child.forked_from_agent_id = Some("root".into());
        let remote = Navigation {
            sessions: vec![fork, child],
            ..Default::default()
        };
        let fleet = [("desk", &home), ("remote", &remote)];

        assert_eq!(
            resolve(&fleet, "remote", "child"),
            Some(BotPath {
                home: page("desk", "Root"),
                workspace: "Home".into(),
                agents: vec![page("remote", "root"), page("remote", "Child")],
            })
        );
    }

    #[test]
    fn only_the_main_session_is_home_even_for_chats_in_the_bot_project() {
        let mut nav = bot();
        nav.sessions[0].workspace_id = None;
        let mut side = agent("side", "desk", "root");
        side.workspace_id = Some("Home".into());
        side.project_id = "bot".into();
        nav.sessions.push(side);
        let fleet = [("desk", &nav)];

        assert!(resolve(&fleet, "desk", "root").unwrap().agents.is_empty());
        assert_eq!(
            resolve(&fleet, "desk", "side").unwrap().agents,
            [page("desk", "side")]
        );
    }

    #[test]
    fn an_agents_own_workspace_does_not_override_bot_ancestry() {
        let home = bot();
        let mut remote = Navigation::default();
        let mut child = agent("child", "desk", "root");
        child.workspace_id = Some("home".into());
        remote.sessions.push(child);
        remote.workspaces.push(Workspace {
            server_id: "remote".into(),
            main_session_id: Some("child".into()),
            project_id: "app".into(),
            ..home.workspaces[0].clone()
        });
        let path =
            |nav: &Navigation| resolve(&[("remote", nav), ("desk", &home)], "remote", "child");
        assert_eq!(path(&remote).unwrap().home, page("desk", "Root"));

        remote.workspaces[0].is_archived = true;
        assert_eq!(path(&remote), None);
    }

    #[test]
    fn a_complete_creator_never_falls_back_to_a_fork_or_a_different_machine() {
        let mut nav = bot();
        let mut child = agent("child", "Desk", "root");
        child.forked_from_agent_machine_id = Some("desk".into());
        child.forked_from_agent_id = Some("root".into());
        nav.sessions.push(child);
        assert_eq!(resolve(&[("desk", &nav)], "desk", "child"), None);

        let mut other = bot();
        other.workspaces[0].server_id = "Desk".into();
        let fleet = [("desk", &nav), ("Desk", &other), ("Desk", &other)];
        assert_eq!(
            resolve(&fleet[..2], "desk", "child").unwrap().home,
            page("Desk", "Root")
        );
        assert_eq!(resolve(&fleet, "desk", "child"), None);
    }

    #[test]
    fn archived_or_detached_links_and_cross_machine_cycles_stop_the_whole_path() {
        let mut nav = bot();
        nav.sessions.push(agent("child", "remote", "helper"));
        let mut remote = Navigation {
            sessions: vec![agent("helper", "desk", "root")],
            ..Default::default()
        };
        let path = |nav: &Navigation, remote: &Navigation| {
            resolve(&[("desk", nav), ("remote", remote)], "desk", "child")
        };
        assert!(path(&nav, &remote).is_some());
        for index in [0, 1] {
            nav.sessions[index].is_archived = true;
            assert_eq!(path(&nav, &remote), None);
            nav.sessions[index].is_archived = false;
        }
        remote.sessions[0].is_archived = true;
        assert_eq!(path(&nav, &remote), None);
        remote.sessions[0].is_archived = false;
        remote.sessions[0].is_detached = true;
        assert_eq!(path(&nav, &remote), None);
        remote.sessions[0].is_detached = false;
        remote.sessions[0].created_by_agent_id = Some("CHILD".into());
        assert_eq!(path(&nav, &remote), None);
    }

    #[test]
    fn a_home_needs_a_consistent_active_bot_workspace_on_its_own_server() {
        let path = |change: fn(&mut Navigation)| {
            let mut nav = bot();
            nav.sessions.push(agent("child", "desk", "root"));
            change(&mut nav);
            resolve(&[("desk", &nav)], "desk", "child")
        };
        assert!(path(|_| {}).is_some());
        assert_eq!(path(|nav| nav.projects[0].is_bot = false), None);
        assert_eq!(path(|nav| nav.workspaces[0].is_archived = true), None);
        assert_eq!(
            path(|nav| nav.workspaces[0].server_id = "remote".into()),
            None
        );
        assert_eq!(
            path(|nav| nav.sessions[0].workspace_id = Some("other".into())),
            None
        );
        assert_eq!(
            path(|nav| nav.sessions[0].project_id = "other".into()),
            None
        );
    }
}
