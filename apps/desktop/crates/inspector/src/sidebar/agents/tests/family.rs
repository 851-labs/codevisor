use super::{Agents, Bots, Client, Navigation, Session, Target, chat, client, sources, workspace};
use crate::sidebar::{ChildAgentEvent, InspectorEvent};

fn inspect(server: &str, id: &str, owner: &Client, sources: &[sources::Source<'_>]) -> Agents {
    sources::resolve(
        server,
        Some(id),
        Some(owner.connection_id()),
        sources,
        &Bots::default(),
    )
    .0
}

fn child(id: &str, machine: &str, parent: &str) -> Session {
    let mut child = chat(id, "");
    child.created_by_agent_machine_id = Some(machine.into());
    child.created_by_agent_id = Some(parent.into());
    child
}

#[test]
fn inspecting_a_peer_resolves_both_generations_and_routes_each_to_its_own_connection() {
    let (desk, peer, other) = (client(), client(), client());
    let local = Navigation {
        workspaces: vec![workspace("root")],
        sessions: vec![chat("ROOT", "")],
        ..Default::default()
    };
    let mut inspected = chat("root", "");
    inspected.forked_from_agent_machine_id = Some("other".into());
    inspected.forked_from_agent_id = Some("unrelated".into());
    let remote = Navigation {
        sessions: vec![inspected],
        ..Default::default()
    };
    let mut fork = child("fork", "desk", "root");
    fork.created_by_agent_id = None;
    fork.forked_from_agent_machine_id = Some("peer".into());
    fork.forked_from_agent_id = Some("ROOT".into());
    let third = Navigation {
        sessions: vec![chat("unrelated", ""), fork],
        ..Default::default()
    };
    let sources = [
        ("other", &other, &third),
        ("peer", &peer, &remote),
        ("desk", &desk, &local),
    ];
    let family = inspect("peer", "ROOT", &peer, &sources);
    let parent = family.parent.as_ref().unwrap();
    assert_eq!(parent.title, "Workspace name");
    let Target::Workspace(id) = &parent.route.target else {
        panic!("the parent has its own workspace")
    };
    assert_eq!(
        parent
            .route
            .event(InspectorEvent::RenameWorkspace(id.clone())),
        ChildAgentEvent {
            connection: desk.connection_id(),
            event: InspectorEvent::RenameWorkspace("workspace".into()),
        }
    );
    let pill = Agents::across("peer", "root", &sources);
    assert!(pill.parent.is_none());
    assert!(family.children == pill.children);
    assert_eq!(family.children.len(), 1);
    let route = &family.children[0].route;
    assert_eq!(
        route.event(InspectorEvent::OpenSession(route.id.clone())),
        ChildAgentEvent {
            connection: other.connection_id(),
            event: InspectorEvent::OpenSession("fork".into()),
        }
    );
    let unapproved = inspect("peer", "root", &peer, &sources[..2]);
    assert!(unapproved.parent.is_none());
    assert_eq!(unapproved.children.len(), 1);
    let stale = inspect("peer", "root", &desk, &sources);
    assert!(stale.parent.is_none() && stale.children.is_empty());
}

#[test]
fn a_cycle_through_a_remote_fork_drops_only_the_cyclic_edges() {
    let (desk, peer) = (client(), client());
    let mut fork = child("third", "peer", "second");
    fork.created_by_agent_machine_id = None;
    fork.forked_from_agent_machine_id = Some("peer".into());
    fork.forked_from_agent_id = Some("SECOND".into());
    let local = Navigation {
        sessions: vec![child("root", "desk", "third"), fork, chat("valid", "")],
        ..Default::default()
    };
    let mut remote = Navigation {
        sessions: vec![chat("second", "")],
        ..Default::default()
    };
    let load = |nav: &Navigation| {
        let sources = [("desk", &desk, &local), ("peer", &peer, nav)];
        let family = inspect("desk", "ROOT", &desk, &sources);
        assert!(family.children == Agents::across("desk", "root", &sources).children);
        family
    };
    let cyclic = load(&remote);
    assert!(cyclic.parent.is_none());
    assert_eq!(cyclic.children.len(), 1);
    assert_eq!(cyclic.children[0].route.id, "valid");
    let branch = inspect(
        "desk",
        "valid",
        &desk,
        &[("desk", &desk, &local), ("peer", &peer, &remote)],
    );
    assert_eq!(branch.parent.unwrap().route.id, "root");

    remote.sessions[0].is_detached = true;
    let detached = load(&remote);
    assert_eq!(detached.parent.unwrap().route.id, "third");
    assert_eq!(detached.children.len(), 1);
}

#[test]
fn duplicate_ids_wrong_machine_and_archives_never_select_a_first_match() {
    let (desk, peer) = (client(), client());
    let mut local = Navigation {
        sessions: vec![chat("root", ""), child("leaf", "peer", "middle")],
        ..Default::default()
    };
    let mut remote = Navigation {
        sessions: vec![chat("middle", "")],
        ..Default::default()
    };
    let inspect_peer = |local: &Navigation, remote: &Navigation| {
        inspect(
            "peer",
            "middle",
            &peer,
            &[("desk", &desk, local), ("peer", &peer, remote)],
        )
    };
    let mut family = inspect_peer(&local, &remote);
    let parent = family.parent.as_ref().unwrap().route.clone();
    family.pending = Some(parent.clone());
    local.sessions.push(chat("ROOT", ""));
    local.sessions[2].is_archived = true;
    assert!(family.replace(inspect_peer(&local, &remote)));
    assert!(family.parent.is_none() && family.pending.is_none());
    assert_eq!(family.children.len(), 1);
    local.sessions.pop();
    assert!(family.replace(inspect_peer(&local, &remote)));
    assert!(family.current(&parent).is_none());

    local.sessions[0].is_archived = true;
    assert!(inspect_peer(&local, &remote).parent.is_none());
    local.sessions[1].server_id = Some("peer".into());
    assert!(inspect_peer(&local, &remote).children.is_empty());
    local.sessions[1].server_id = Some("desk".into());
    let duplicate = local.sessions[1].clone();
    local.sessions.push(duplicate);
    assert!(inspect_peer(&local, &remote).children.is_empty());

    local.sessions.pop();
    local.sessions[0].is_archived = false;
    remote.sessions.push(chat("MIDDLE", ""));
    let ambiguous = inspect_peer(&local, &remote);
    assert!(ambiguous.parent.is_none() && ambiguous.children.is_empty());
    remote.sessions.pop();
    let aliased = inspect(
        "peer",
        "middle",
        &peer,
        &[
            ("desk", &desk, &local),
            ("peer", &peer, &remote),
            ("alias", &peer, &remote),
        ],
    );
    assert!(aliased.parent.is_none() && aliased.children.is_empty());
}

#[test]
fn old_menu_routes_expire_when_the_inspected_chat_or_its_relative_is_replaced() {
    let desk = client();
    let mut nav = Navigation {
        sessions: vec![chat("root", "initial"), chat("a", ""), chat("b", "")],
        ..Default::default()
    };
    let load = |nav: &Navigation, id: &str| inspect("desk", id, &desk, &[("desk", &desk, nav)]);
    let mut family = load(&nav, "a");
    let original = family.parent.as_ref().unwrap().route.clone();
    assert!(family.replace(load(&nav, "b")));
    assert!(family.current(&original).is_none());

    let current = family.parent.as_ref().unwrap().route.clone();
    nav.sessions[0].created_at = "replacement".into();
    assert!(family.replace(load(&nav, "b")));
    assert!(family.current(&current).is_none());

    let previous = family.parent.as_ref().unwrap().route.clone();
    nav.sessions[2].is_detached = true;
    nav.sessions[0].created_by_agent_id = Some("b".into());
    assert!(family.replace(load(&nav, "b")));
    assert!(family.parent.is_none());
    assert_eq!(family.children[0].route.id, "root");
    assert!(family.current(&previous).is_none());
}
