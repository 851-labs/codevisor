mod batch;
mod bots;
mod family;
mod placement;

use super::{Agents, Bots, Client, Navigation, Session, Target, Workspace, sources};
use serde_json::json;

pub(super) use batch::count;

impl Agents {
    pub(super) fn related(source: sources::Source<'_>, id: Option<&str>) -> Self {
        sources::resolve(
            source.0,
            id,
            Some(source.1.connection_id()),
            &[source],
            &Bots::default(),
        )
        .0
    }

    fn across(server: &str, id: &str, sources: &[sources::Source<'_>]) -> Self {
        sources::resolve(server, Some(id), None, sources, &Bots::default()).0
    }
}

pub(super) fn client() -> Client {
    Client::new("http://127.0.0.1:9101", None).unwrap()
}

pub(super) fn chat(id: &str, created_at: &str) -> Session {
    serde_json::from_value(json!({
        "id": id, "projectId": "project", "title": id, "harnessId": "codex",
        "createdAt": created_at, "createdByAgentId": "ROOT", "createdByAgentMachineId": "desk"
    }))
    .unwrap()
}

fn workspace(main: &str) -> Workspace {
    serde_json::from_value(json!({
        "id": "workspace", "projectId": "project", "name": "Workspace name", "serverId": "desk",
        "handle": "workspace", "createdAt": "", "isArchived": false, "mainSessionId": main
    }))
    .unwrap()
}

#[test]
fn direct_children_use_the_first_complete_source_and_sort_by_creation() {
    let mut fork = chat("fork", "2026-01-01T00:00:00-02:00");
    fork.created_by_agent_machine_id = None;
    fork.forked_from_agent_id = Some("root".into());
    fork.forked_from_agent_machine_id = Some("desk".into());
    let mut remote = fork.clone();
    remote.id = "remote".into();
    remote.created_by_agent_machine_id = Some("other".into());
    let mut detached = fork.clone();
    detached.id = "detached".into();
    detached.is_detached = true;
    let mut archived = chat("archived", "");
    archived.is_archived = true;
    let mut grandchild = chat("grandchild", "");
    grandchild.created_by_agent_id = Some("fork".into());

    let nav = Navigation {
        sessions: vec![
            chat("root", ""),
            fork,
            remote,
            detached,
            archived,
            grandchild,
            chat("first", "2026-01-01T01:00:00Z"),
        ],
        ..Default::default()
    };
    let client = client();
    let source = ("desk", &client, &nav);
    let agents = Agents::related(source, Some("root"));
    assert!(agents.parent.is_none());
    assert_eq!(
        agents
            .children
            .iter()
            .map(|agent| agent.route.id.as_str())
            .collect::<Vec<_>>(),
        ["first", "fork"]
    );
    let fork = Agents::related(source, Some("fork"));
    assert_eq!(fork.parent.unwrap().route.id, "root");
    assert_eq!(fork.children[0].route.id, "grandchild");
    for id in ["remote", "detached"] {
        assert!(Agents::related(source, Some(id)).parent.is_none());
    }
}

#[test]
fn navigation_changes_invalidate_actions_and_exclude_archived_or_foreign_workspaces() {
    let mut child = chat("agent", "");
    child.workspace_id = Some("workspace".into());
    let mut nav = Navigation {
        sessions: vec![chat("root", ""), child],
        workspaces: vec![workspace("root")],
        ..Default::default()
    };
    let client = client();
    let children = |nav: &Navigation| Agents::related(("desk", &client, nav), Some("root"));
    let mut agents = children(&nav);
    let original = agents.children[0].clone();
    assert_eq!(original.route.target, Target::Chat { can_archive: true });
    assert_eq!(original.title, "agent");

    nav.workspaces[0].main_session_id = None;
    assert!(agents.replace(children(&nav)));
    assert_eq!(
        agents.children[0].route.target,
        Target::Chat { can_archive: false }
    );
    assert!(agents.current(&original.route).is_none());

    nav.workspaces[0].main_session_id = Some("agent".into());
    let unassigned = agents.children[0].route.clone();
    assert!(agents.replace(children(&nav)));
    assert!(agents.current(&unassigned).is_none());
    assert_eq!(
        agents.children[0].route.target,
        Target::Workspace("workspace".into())
    );
    assert_eq!(agents.children[0].title, "Workspace name");

    nav.workspaces[0].server_id = "other".into();
    assert!(children(&nav).children.is_empty());
    nav.workspaces[0].server_id = "desk".into();
    nav.workspaces[0].is_archived = true;
    assert!(children(&nav).children.is_empty());
    nav.workspaces.clear();
    nav.sessions[0].is_archived = true;
    assert!(
        Agents::related(("desk", &client, &nav), Some("agent"))
            .parent
            .is_none()
    );
}

#[test]
fn first_chat_fallback_respects_the_pane_machine_and_quiet_agent_status() {
    let mut child = chat("agent", "");
    child.sidebar_state = "unread".into();
    child.latest_attention_sequence = Some(3);
    let mut home = workspace("agent");
    home.main_session_id = None;
    let mut nav = Navigation {
        sessions: vec![chat("root", ""), child],
        workspaces: vec![home],
        panes: vec![
            serde_json::from_value(json!({
                "id":"pane","workspaceId":"workspace","title":"Tab","providerId":"codevisor",
                "paneType":"chat","resourceKind":"session","resourceId":"agent",
                "resourceServerId":"desk","revision":1,"createdAt":""
            }))
            .unwrap(),
        ],
        ..Default::default()
    };
    let client = client();
    let list = |nav: &Navigation| Agents::related(("desk", &client, nav), Some("root"));
    let child = list(&nav).children.remove(0);
    assert_eq!(child.route.target, Target::Workspace("workspace".into()));
    assert!(child.attention.is_none());
    assert!(child.mark == super::Mark::Harness);
    nav.panes[0].resource_server_id = Some("elsewhere".into());
    assert!(list(&nav).children.is_empty());

    nav.panes[0].resource_server_id = None;
    nav.workspaces[0].project_id = "host".into();
    let hosted = list(&nav).children.remove(0);
    assert_eq!(hosted.title, "agent");
    assert_eq!(hosted.route.target, Target::Chat { can_archive: true });
    nav.sessions[1].workspace_id = Some("workspace".into());
    assert!(list(&nav).children.is_empty());
}

#[test]
fn peer_children_match_the_owner_pair_and_keep_their_own_connections() {
    let (desk, peer) = (client(), client());
    let local = Navigation {
        sessions: vec![chat("root", ""), chat("same", "2026-05-01T03:00:00Z")],
        ..Default::default()
    };
    let mut unrelated = chat("other", "");
    unrelated.created_by_agent_machine_id = Some("peer".into());
    let mut fork = chat("same", "2026-05-01T02:00:00Z");
    fork.created_by_agent_id = None;
    fork.forked_from_agent_id = Some("root".into());
    fork.forked_from_agent_machine_id = Some("desk".into());
    let mut working = chat("grandchild", "");
    working.created_by_agent_id = Some("SAME".into());
    working.created_by_agent_machine_id = Some("peer".into());
    working.sidebar_state = "inProgress".into();
    let remote = Navigation {
        sessions: vec![
            unrelated,
            fork,
            working,
            chat("root", "2026-05-01T04:00:00Z"),
        ],
        ..Default::default()
    };
    let owner = ("desk", &desk, &local);
    let guest = ("peer", &peer, &remote);
    let mut agents = Agents::across("desk", "ROOT", &[guest, owner]);
    let rows: Vec<_> = agents
        .children
        .iter()
        .map(|agent| (agent.route.id.as_str(), agent.route.client.connection_id()))
        .collect();
    assert_eq!(
        rows,
        [
            ("same", peer.connection_id()),
            ("same", desk.connection_id()),
            ("root", peer.connection_id()),
        ]
    );
    assert!(agents.children[0].mark == super::Mark::Waiting);
    assert_eq!(agents.children[0].subtitle, "Waiting");
    let mut sleeping = remote.clone();
    sleeping.set_sandbox_suspended(true);
    let paused = Agents::across("desk", "ROOT", &[("peer", &peer, &sleeping), owner]);
    assert!(paused.children[0].mark == super::Mark::Harness);
    assert!(!paused.children[0].subtitle.contains("Waiting"));
    assert_eq!(
        paused.children[0].route.client.connection_id(),
        peer.connection_id()
    );
    assert!(agents.children[1].mark == super::Mark::Harness);
    assert!(!agents.replace(Agents::across("desk", "root", &[owner, guest])));
    assert!(Agents::across("desk", "root", &[guest]).children.is_empty());
    let duplicate = client();
    let ambiguous = Agents::across(
        "desk",
        "root",
        &[owner, guest, ("peer", &duplicate, &remote)],
    );
    assert_eq!(ambiguous.children.len(), 1);
    assert_eq!(
        ambiguous.children[0].route.client.connection_id(),
        desk.connection_id()
    );
}

#[test]
fn a_withdrawn_source_invalidates_pending_work_and_old_menus_even_if_it_returns() {
    let (desk, peer) = (client(), client());
    let mut local = Navigation {
        sessions: vec![chat("root", "")],
        ..Default::default()
    };
    let remote = Navigation {
        sessions: vec![chat("child", "")],
        ..Default::default()
    };
    let list = |host: &Client, peer: &Client| {
        Agents::across(
            "desk",
            "root",
            &[("desk", host, &local), ("peer", peer, &remote)],
        )
    };
    let mut agents = list(&desk, &peer);
    let old = agents.children[0].route.clone();
    agents.pending = Some(old.clone());
    assert!(agents.replace(Agents::default()));
    assert!(agents.pending.is_none());
    assert!(agents.replace(list(&desk, &peer)));
    assert!(agents.current(&old).is_none());

    let returned = agents.children[0].route.clone();
    assert!(agents.replace(list(&desk, &client())));
    assert!(agents.current(&returned).is_none());
    assert!(agents.replace(list(&desk, &peer)));
    assert!(agents.replace(list(&client(), &peer)));

    local.sessions[0].is_archived = true;
    assert!(
        Agents::across(
            "desk",
            "root",
            &[("desk", &desk, &local), ("peer", &peer, &remote)]
        )
        .children
        .is_empty()
    );
}
