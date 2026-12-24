use desktop_core::navigation::{Navigation, Pane, Session, Workspace};
use std::collections::HashSet;

#[derive(Clone, Copy)]
pub(super) struct Host<'a> {
    pub server: &'a str,
    pub nav: &'a Navigation,
}

pub(super) enum Destination<'a> {
    Existing(&'a str, &'a Pane),
    Workspace(&'a str, &'a Workspace),
    New,
    Fetch(String),
}

impl<'a> Host<'a> {
    pub fn pane(self, server: &str, session: &str) -> Option<&'a Pane> {
        self.matching(server, session).next()
    }

    pub fn guest(self, server: &str, session: &str, selected: Option<&str>) -> Option<&'a Pane> {
        if server == self.server {
            return None;
        }
        self.matching(server, session)
            .filter(|pane| {
                self.nav
                    .workspace(&pane.workspace_id)
                    .is_some_and(|ws| ws.server_id == self.server && !ws.is_archived)
            })
            .max_by_key(|pane| Some(pane.workspace_id.as_str()) == selected)
    }

    fn matching<'b>(self, server: &'b str, session: &'b str) -> impl Iterator<Item = &'a Pane> + 'b
    where
        'a: 'b,
    {
        self.nav.panes.iter().filter(move |pane| {
            pane.resource_server_id.as_deref().unwrap_or(self.server) == server
                && pane
                    .session_id()
                    .is_some_and(|id| id.eq_ignore_ascii_case(session))
                && self.nav.workspace(&pane.workspace_id).is_some()
        })
    }

    fn assigned(self, chat: &Session) -> Option<&'a Workspace> {
        chat.workspace_id
            .as_deref()
            .and_then(|id| self.nav.workspace(id))
            .or_else(|| {
                self.nav.workspaces.iter().find(|ws| {
                    ws.main_session_id
                        .as_ref()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&chat.id))
                })
            })
    }
}

fn showing<'a>(hosts: &[Host<'a>], server: &str, id: &str) -> Option<(&'a str, &'a Pane)> {
    hosts
        .iter()
        .find_map(|host| Some((host.server, host.pane(server, id)?)))
}

pub(super) fn resolve<'a>(hosts: &[Host<'a>], server: &str, id: &str) -> Option<Destination<'a>> {
    let home = |server: &str| hosts.iter().copied().find(|host| host.server == server);
    if let Some((server, pane)) = showing(hosts, server, id) {
        return Some(Destination::Existing(server, pane));
    }
    let mut host = home(server)?;
    let mut chat = host.nav.session(id)?;
    if chat.is_archived || host.nav.project(&chat.project_id)?.is_bot {
        return None;
    }
    if let Some(ws) = host.assigned(chat) {
        return (!ws.is_archived && ws.project_id.eq_ignore_ascii_case(&chat.project_id))
            .then_some(Destination::Workspace(host.server, ws));
    }
    let mut seen = HashSet::new();
    while !chat.is_detached {
        if !seen.insert((host.server, chat.id.to_ascii_lowercase())) {
            return None;
        }
        let Some((creator, server)) = chat
            .created_by_agent_id
            .as_deref()
            .zip(chat.created_by_agent_machine_id.as_deref())
        else {
            break;
        };
        let Some(creator_host) = home(server) else {
            return Some(Destination::Fetch(server.to_owned()));
        };
        host = creator_host;
        chat = host.nav.session(creator)?;
        if chat.is_archived {
            return None;
        }
        let workspace = showing(hosts, server, creator)
            .and_then(|(server, pane)| {
                let owner = home(server)?;
                Some((owner, owner.nav.workspace(&pane.workspace_id)?))
            })
            .or_else(|| Some((host, host.assigned(chat)?)));
        if let Some((owner, ws)) = workspace {
            if owner.nav.project(&ws.project_id)?.is_bot || ws.is_archived {
                return None;
            }
            return Some(Destination::Workspace(owner.server, ws));
        }
    }
    Some(Destination::New)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn navigation(server: &str) -> Navigation {
        serde_json::from_value(json!({
            "eventCursor":0, "panes":[], "checkouts":[],
            "projects":[{"id":"p","name":"Project","locations":[]}],
            "workspaces":[{"id":"ws", "serverId":server, "projectId":"p",
                "mainSessionId":"parent","handle":"one", "createdAt":"", "name":"One", "isArchived":false}],
            "sessions":[
                {"id":"parent","projectId":"p","title":"Main","harnessId":"h","createdAt":""},
                {"id":"child","projectId":"p","title":"Child","harnessId":"h","createdAt":"",
                 "createdByAgentMachineId":"owner","createdByAgentId":"parent"}
            ]
        })).unwrap()
    }

    #[test]
    fn guest_child_uses_the_creator_workspace_and_requires_the_correct_server() {
        let guest = navigation("guest");
        let owner = navigation("owner");
        let hosts = [
            Host {
                server: "guest",
                nav: &guest,
            },
            Host {
                server: "owner",
                nav: &owner,
            },
        ];
        assert!(
            matches!(resolve(&hosts, "guest", "child"),Some(Destination::Workspace("owner",ws)) if ws.id == "ws")
        );
        assert!(
            matches!(resolve(&hosts[..1], "guest", "child"),Some(Destination::Fetch(id)) if id == "owner")
        );
        assert!(resolve(&hosts, "owner", "nonexistent").is_none());
    }

    #[test]
    fn a_present_chat_belongs_to_its_resource_server_even_if_session_ids_collide() {
        let mut nav = navigation("owner");
        nav.panes.push(serde_json::from_value(json!({
            "id":"pane","workspaceId":"ws","providerId":"codevisor","paneType":"chat","title":"Guest",
            "resourceId":"child","resourceKind":"session","resourceServerId":"guest","createdAt":"","revision":1
        })).unwrap());
        let hosts = [Host {
            server: "owner",
            nav: &nav,
        }];
        assert!(
            matches!(resolve(&hosts,"guest","CHILD"),Some(Destination::Existing("owner",pane)) if pane.id=="pane")
        );
        assert!(matches!(
            resolve(&hosts, "owner", "child"),
            Some(Destination::Workspace("owner", _))
        ));
    }

    #[test]
    fn notifications_only_use_live_guest_tabs_and_prefer_the_current_workspace() {
        let mut nav = navigation("host");
        let mut ws = nav.workspaces[0].clone();
        ws.id = "elsewhere".into();
        nav.workspaces.push(ws);
        for id in ["ws", "elsewhere"] {
            nav.panes.push(serde_json::from_value(json!({
                "id":id,"workspaceId":id,"providerId":"codevisor","paneType":"chat","title":"Guest",
                "resourceId":"child","resourceKind":"session","resourceServerId":"guest","createdAt":"","revision":1
            })).unwrap());
        }
        let locate = |nav: &Navigation, server: &str| {
            Host {
                nav,
                server: "host",
            }
            .guest(server, "CHILD", Some("ws"))
            .map(|pane| pane.id.clone())
        };
        assert_eq!(locate(&nav, "guest").as_deref(), Some("ws"));
        assert!(locate(&nav, "host").is_none());
        assert!(locate(&nav, "other").is_none());
        nav.workspaces[0].is_archived = true;
        assert_eq!(locate(&nav, "guest").as_deref(), Some("elsewhere"));
        nav.workspaces[1].server_id = "other".into();
        assert!(locate(&nav, "guest").is_none());
    }

    #[test]
    fn real_workspace_assignment_wins_and_detachment_or_fork_breaks_creator_ownership() {
        let mut nav = navigation("owner");
        let check = |nav: &Navigation| {
            matches!(
                resolve(
                    &[Host {
                        server: "owner",
                        nav
                    }],
                    "owner",
                    "child"
                ),
                Some(Destination::New)
            )
        };
        nav.sessions[1].is_detached = true;
        assert!(check(&nav));
        nav.sessions[1].is_detached = false;
        nav.sessions[1].created_by_agent_id = None;
        nav.sessions[1].forked_from_agent_id = Some("parent".into());
        nav.sessions[1].forked_from_agent_machine_id = Some("owner".into());
        assert!(check(&nav));
        nav.sessions[1].workspace_id = Some("ws".into());
        assert!(matches!(
            resolve(
                &[Host {
                    server: "owner",
                    nav: &nav
                }],
                "owner",
                "child"
            ),
            Some(Destination::Workspace("owner", _))
        ));
    }

    #[test]
    fn cycles_archives_and_bot_workspaces_do_not_create_duplicate_panes() {
        let mut nav = navigation("owner");
        let denied = |nav: &Navigation| {
            resolve(
                &[Host {
                    server: "owner",
                    nav,
                }],
                "owner",
                "child",
            )
            .is_none()
        };
        nav.projects[0].is_bot = true;
        assert!(denied(&nav));
        nav.projects[0].is_bot = false;
        nav.workspaces[0].is_archived = true;
        assert!(denied(&nav));
        nav.workspaces.clear();
        nav.sessions[0].created_by_agent_id = Some("child".into());
        nav.sessions[0].created_by_agent_machine_id = Some("owner".into());
        assert!(denied(&nav));
    }
}
