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
        let fleet = self
            .agent_sources(cx)
            .into_iter()
            .map(|(id, _, nav)| (id, nav))
            .collect::<Vec<_>>();
        let sidebar = self.bot_sidebar.read(cx);
        resolve_with(&fleet, server, session, |server, session| {
            sidebar.is_archived_on(server, session).is_some()
        })
    }
}

#[cfg(test)]
fn resolve(fleet: &[(&str, &Navigation)], server: &str, session: &str) -> Option<BotPath> {
    resolve_with(fleet, server, session, |_, _| false)
}

fn resolve_with(
    fleet: &[(&str, &Navigation)],
    server: &str,
    session: &str,
    registered: impl Fn(&str, &str) -> bool,
) -> Option<BotPath> {
    let mut next = (server, session);
    let mut seen = HashSet::new();
    let mut agents = Vec::new();

    loop {
        let (server, id) = next;
        let nav = navigation(fleet, server)?;
        let mut chats = nav
            .sessions
            .iter()
            .filter(|chat| chat.id.eq_ignore_ascii_case(id));
        let chat = chats.next()?;
        if chats.next().is_some()
            || chat
                .server_id
                .as_deref()
                .is_some_and(|actual| actual != server)
        {
            return None;
        }
        if chat.is_archived || chat.id.is_empty() || !seen.insert((server, chat.id.as_str())) {
            return None;
        }

        let link = page_link(nav, server, chat, &registered)?;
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

fn page_link<'a>(
    nav: &'a Navigation,
    server: &str,
    chat: &'a Session,
    registered: &impl Fn(&str, &str) -> bool,
) -> Option<Link<'a>> {
    let mut workspaces = nav.workspaces.iter().filter(|ws| assigned(ws, chat));
    if let Some(ws) = workspaces.next() {
        if workspaces.next().is_some() || !available(ws, server, chat) {
            return None;
        }
        let linked = chat.created_by_agent_id.is_some() || chat.forked_from_agent_id.is_some();
        if is_home(nav, ws, chat) && (!linked || registered(server, &chat.id)) {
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

    fn same_project() -> Navigation {
        let mut nav = bot();
        let mut child = agent("child", "desk", "root");
        child.project_id = "bot".into();
        child.workspace_id = Some("extra".into());
        nav.sessions.push(child);
        nav.workspaces.push(Workspace {
            id: "extra".into(),
            main_session_id: Some("child".into()),
            ..nav.workspaces[0].clone()
        });
        nav
    }

    #[test]
    fn only_a_registered_bot_can_override_ancestry_in_a_second_bot_workspace() {
        let mut nav = same_project();
        let fleet = [("desk", &nav)];
        let path = resolve(&fleet, "desk", "child").unwrap();
        assert_eq!(path.home, page("desk", "Root"));
        assert_eq!(path.agents, [page("desk", "child")]);
        let bot = resolve_with(&fleet, "desk", "child", |machine, id| {
            machine == "desk" && id == "child"
        })
        .unwrap();
        assert!(bot.agents.is_empty());
        assert_eq!(bot.home, page("desk", "child"));
        nav.sessions[1].server_id = Some("old".into());
        assert!(resolve(&[("desk", &nav)], "desk", "child").is_none());
        nav.sessions[1].server_id = None;
        nav.sessions.push(nav.sessions[1].clone());
        assert!(resolve(&[("desk", &nav)], "desk", "child").is_none());
    }

    #[test]
    fn archived_helper_has_a_separate_live_bot_home_only_when_both_records_agree() {
        let mut nav = same_project();
        let home = |nav: &Navigation| {
            nav.bot_helper_home("desk", &nav.workspaces[1], ["Root"])
                .map(|s| s.id.clone())
        };
        nav.workspaces[1].is_archived = true;
        assert!(home(&nav).is_none());
        nav.sessions[1].is_archived = true;
        assert_eq!(home(&nav).as_deref(), Some("Root"));
        assert!(
            nav.bot_helper_home("desk", &nav.workspaces[1], ["child"])
                .is_none()
        );
        nav.sessions[1].is_archived = false;
        assert!(home(&nav).is_none());
        nav.sessions[1].is_archived = true;
        nav.sessions[0].is_archived = true;
        nav.workspaces[0].is_archived = true;
        assert!(home(&nav).is_none());
    }

    #[test]
    fn a_separate_helper_requires_a_single_confirmed_live_bot_home() {
        let nav = same_project();
        let lookup = |nav: &Navigation| {
            nav.bot_helper_home("desk", &nav.workspaces[1], ["root"])
                .map(|s| s.id.clone())
        };
        assert_eq!(lookup(&nav).as_deref(), Some("Root"));
        for roster in [&[][..], &["child"], &["root", "child"], &["Root", "ROOT"]] {
            assert!(
                nav.bot_helper_home("desk", &nav.workspaces[1], roster.iter().copied())
                    .is_none()
            );
        }
        assert!(
            nav.bot_helper_home("desk", &nav.workspaces[0], ["root"])
                .is_none()
        );
        assert!(
            nav.bot_helper_home("other", &nav.workspaces[1], ["root"])
                .is_none()
        );
        let invalid = |change: fn(&mut Navigation)| {
            let mut nav = same_project();
            change(&mut nav);
            assert!(lookup(&nav).is_none());
        };
        invalid(|nav| nav.workspaces[0].is_archived = true);
        invalid(|nav| nav.sessions[1].is_detached = true);
        invalid(|nav| nav.sessions[1].created_by_agent_machine_id = None);
        invalid(|nav| nav.sessions[1].workspace_id = Some("home".into()));
        invalid(|nav| nav.sessions[0].is_archived = true);
        invalid(|nav| nav.workspaces.push(nav.workspaces[1].clone()));
        invalid(|nav| nav.sessions.push(nav.sessions[0].clone()));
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
