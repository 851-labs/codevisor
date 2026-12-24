use super::{
    Desk, PeerAction, PeerTarget,
    host::{self, Destination, Host},
};
use crate::desk::workspace::Tab;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{
    Client, ConnectionId,
    navigation::{Machine, Navigation, Pane, Session, Workspace},
    segment, sync,
};
use gpui::{Context, Window};
use serde_json::{Value, json};
use uuid::Uuid;

struct Endpoint {
    client: Client,
    machine: Machine,
}

impl Endpoint {
    fn from_desk(desk: &Desk) -> Self {
        Self {
            client: desk.client.clone(),
            machine: desk.machine.clone(),
        }
    }
}

impl Desk {
    pub(crate) fn open_guest_notification(
        &mut self,
        source: ConnectionId,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.visible || self.loading || self.offline.is_some() {
            return false;
        }
        let Some(machine) = self.machine_for(source) else {
            return false;
        };
        let host = Host {
            server: &self.machine.id,
            nav: &self.nav,
        };
        let Some(pane) = host.guest(&machine.id, id, self.state.selected.as_deref()) else {
            return false;
        };
        if self
            .session_client(Some(&machine.id))
            .is_none_or(|owner| owner.connection_id() != source)
            || self.bot_path(&machine.id, id, cx).is_some()
        {
            return false;
        }
        let pane = pane.clone();
        self.pending_tool = None;
        self.reveal_pane(&pane, None, window, cx);
        true
    }

    pub fn pick_session(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.cancel_selection();
        self.pending_session = None;
        self.pending = None;
        if self
            .pending_tool
            .as_ref()
            .is_some_and(|(session, _)| session != id)
        {
            self.pending_tool = None;
        }
        if let Some((owner, launch)) = self
            .nav
            .session(id)
            .and_then(|session| self.pending_at(session.workspace_id.as_deref()?, Some(id), cx))
        {
            self.open_pending(owner, launch, window, cx);
            return;
        }
        if self.route_bot_page(self.client.connection_id(), id, window, cx) {
            return;
        }
        let source = &self.machine.id;
        let host = Host {
            server: source,
            nav: &self.nav,
        };
        if let Some(pane) = host.pane(source, id).cloned() {
            self.reveal_pane(&pane, None, window, cx);
            return;
        }
        let mut endpoints = vec![Endpoint::from_desk(self)];
        for peer in &self.peers {
            let Some(other) = peer.desk.upgrade() else {
                continue;
            };
            let desk = other.read(cx);
            let host = Host {
                server: &desk.machine.id,
                nav: &desk.nav,
            };
            if let Some(pane) = host.pane(source, id) {
                self.send_to_peer(
                    PeerTarget {
                        connection: peer.connection,
                        action: PeerAction::Reveal(Box::new(pane.clone())),
                    },
                    cx,
                );
                return;
            }
            if desk.offline.is_none() {
                endpoints.push(Endpoint::from_desk(desk));
            }
        }
        let id = id.to_owned();
        self.pending_session = Some(desktop_ui::run_in(
            window,
            cx,
            async move { restore(endpoints, &id).await },
            |this, result, window, cx| {
                this.pending_session = None;
                match result {
                    Ok((connection, pane)) if connection == this.client.connection_id() => {
                        this.reveal_pane(&pane, None, window, cx);
                    }
                    Ok((connection, pane)) => this.send_to_peer(
                        PeerTarget {
                            connection,
                            action: PeerAction::Reveal(Box::new(pane)),
                        },
                        cx,
                    ),
                    Err(error) => {
                        this.pending_tool = None;
                        this.notice = Some(error.to_string());
                    }
                }
            },
        ));
    }
}

async fn restore(endpoints: Vec<Endpoint>, id: &str) -> Result<(ConnectionId, Pane)> {
    let source = &endpoints[0].machine.id;
    let mut snapshots = vec![];
    let mut next = &endpoints[0];
    loop {
        let nav = sync::verified_navigation(next.client.clone(), &next.machine).await?;
        snapshots.push((next, nav));
        let hosts = snapshots
            .iter()
            .map(|(endpoint, nav)| Host {
                server: &endpoint.machine.id,
                nav,
            })
            .collect::<Vec<_>>();
        let endpoint = |server: &str| {
            endpoints
                .iter()
                .find(|e| e.machine.id == server)
                .context("Connect the machine that owns this workspace first.")
        };
        let plan = host::resolve(&hosts, source, id)
            .context("This chat is unavailable on this machine.")?;
        let (target, workspace) = match plan {
            Destination::Fetch(server) => {
                next = endpoint(&server)?;
                continue;
            }
            Destination::Existing(server, pane) => {
                return Ok((endpoint(server)?.client.connection_id(), pane.clone()));
            }
            Destination::Workspace(server, ws) => (endpoint(server)?, Some(ws.id.clone())),
            Destination::New => (&endpoints[0], None),
        };
        ensure!(
            !target.client.is_runner() && !endpoints[0].client.is_runner(),
            "This chat isn’t listed by the sandbox. Refresh the workspace and try again."
        );
        let nav = &snapshots[0].1;
        let chat = nav.session(id).context("Chat is no longer available.")?;
        let destination = snapshots
            .iter()
            .find(|(e, _)| e.machine.id == target.machine.id)
            .map(|(_, nav)| nav)
            .context("Workspace disconnected.")?;
        ensure!(
            !destination.panes.iter().any(|p| p
                .session_id()
                .is_some_and(|session| session.eq_ignore_ascii_case(id))),
            "This workspace already has a chat with the same ID from another machine."
        );
        let client = &target.client;
        let workspace = match workspace {
            Some(id) => id,
            None => create_workspace(client, source, nav, chat).await?,
        };
        let server = (target.machine.id != *source).then_some(source.as_str());
        let tab = Tab::chat(chat, server);
        let pane_id = Uuid::new_v4().to_string();
        let path = format!("/v1/workspaces/{}/panes/{pane_id}", segment(&workspace));
        let pane: Pane = client.put(&path, &tab.body()).await?;
        ensure!(
            pane.id == pane_id
                && pane.workspace_id == workspace
                && pane
                    .resource_server_id
                    .as_deref()
                    .unwrap_or(&target.machine.id)
                    == source
                && pane
                    .session_id()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&chat.id)),
            "The server returned a different chat pane."
        );
        return Ok((client.connection_id(), pane));
    }
}

fn workspace_body(server: &str, nav: &Navigation, chat: &Session) -> Result<Value> {
    let project = nav
        .project(&chat.project_id)
        .context("The chat’s project is unavailable.")?;
    let location = project.locations.iter().find(|loc| loc.server_id == server);
    let initial = chat.worktree_name.as_deref().unwrap_or_else(|| {
        if project.is_scratch && location.is_none() {
            &chat.title
        } else {
            &project.name
        }
    });
    let name = if initial.is_empty() {
        "Workspace"
    } else {
        initial
    };
    let mut body = json!({"name":name, "hasCustomName":false, "projectId":project.id});
    if let Some(root) = chat
        .cwd
        .as_deref()
        .filter(|path| !path.trim().is_empty())
        .or_else(|| location.map(|loc| loc.folder_path.as_str()))
    {
        body["rootDirectory"] = json!(root);
    }
    Ok(body)
}

async fn create_workspace(
    client: &Client,
    server: &str,
    nav: &Navigation,
    chat: &Session,
) -> Result<String> {
    let id = chat
        .workspace_id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .unwrap_or_else(Uuid::new_v4)
        .to_string();
    let body = workspace_body(server, nav, chat)?;
    let ws: Workspace = client.put(&format!("/v1/workspaces/{id}"), &body).await?;
    ensure!(
        ws.id == id
            && ws.server_id == server
            && !ws.is_archived
            && ws.project_id == chat.project_id,
        "The chat’s workspace changed. Open the chat again."
    );
    Ok(ws.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_workspaces_follow_the_project_location_and_worktree_on_the_originating_server() {
        let mut nav = Navigation::default();
        nav.projects.push(serde_json::from_value(json!({
            "id":"p","name":"Project","locations":[{"serverId":"remote","folderPath":"/wrong"},{"serverId":"local","folderPath":"/here"}]
        })).unwrap());
        let mut chat: Session = serde_json::from_value(json!({
            "id":"child","projectId":"p","title":"Idea","harnessId":"h","createdAt":""
        }))
        .unwrap();
        let body = workspace_body("local", &nav, &chat).unwrap();
        assert_eq!(
            body,
            json!({"name":"Project","projectId":"p","hasCustomName":false,"rootDirectory":"/here"})
        );
        nav.projects[0].is_scratch = true;
        let scratch = workspace_body("new", &nav, &chat).unwrap();
        assert_eq!(scratch["name"], "Idea");
        assert!(scratch.get("rootDirectory").is_none());
        chat.cwd = Some("/trees/feature".into());
        chat.worktree_name = Some("feature".into());
        let tree = workspace_body("local", &nav, &chat).unwrap();
        assert_eq!(tree["name"], "feature");
        assert_eq!(tree["rootDirectory"], "/trees/feature");
        assert!(
            Tab::chat(&chat, None)
                .body()
                .get("resourceServerId")
                .is_none()
        );
        let guest = Tab::chat(&chat, Some("remote")).body();
        assert_eq!(guest["resourceServerId"], "remote");
        assert_eq!(guest["resourceKind"], "session");
        assert_eq!(guest["resourceId"], "child");
    }
}
