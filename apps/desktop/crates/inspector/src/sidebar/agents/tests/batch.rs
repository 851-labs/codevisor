use super::{Navigation, chat, client, workspace};
use crate::sidebar::agents::{AgentFamilies, Agents, Mark, Target};
use serde_json::json;
use std::{cell::Cell, rc::Rc};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub(in crate::sidebar::agents) struct Cost {
    pub fleets: usize,
    pub projects: usize,
    pub workspaces: usize,
    pub panes: usize,
    pub sessions: usize,
    pub links: usize,
    pub families: usize,
    pub children: usize,
}

thread_local! {
    static COST: Cell<Cost> = Cell::default();
}

pub(in crate::sidebar::agents) fn count(update: impl FnOnce(&mut Cost)) {
    COST.with(|cost| {
        let mut value = cost.get();
        update(&mut value);
        cost.set(value);
    });
}

#[test]
fn many_sparse_targets_share_one_fleet_and_only_visit_their_direct_children() {
    const TOTAL: usize = 2048;
    const VISIBLE: usize = 128;
    const CHILDREN: usize = 16;
    let desk = client();
    let connection = desk.connection_id();
    let mut nav = Navigation::default();
    let template = chat("session", "");
    let home = workspace("session");
    let project: desktop_core::navigation::Project = serde_json::from_value(json!({
        "id":"project", "name":"Example", "locations":[]
    }))
    .unwrap();
    let pane: desktop_core::navigation::Pane = serde_json::from_value(json!({
        "id":"pane","workspaceId":"workspace","title":"Tab","providerId":"codevisor",
        "paneType":"chat","resourceKind":"session","resourceId":"session",
        "resourceServerId":"desk","revision":1,"createdAt":""
    }))
    .unwrap();
    for i in 0..TOTAL {
        let mut session = template.clone();
        session.id = format!("s{i}");
        session.project_id = format!("p{i}");
        session.workspace_id = Some(format!("w{i}"));
        session.created_by_agent_id = if i < VISIBLE {
            None
        } else if i < VISIBLE + CHILDREN {
            Some(format!("S{}", i - VISIBLE))
        } else {
            session.sidebar_state = "inProgress".into();
            Some(format!("s{}", i - 1))
        };
        let mut ws = home.clone();
        ws.id = format!("w{i}");
        ws.main_session_id = Some(session.id.clone());
        ws.project_id = session.project_id.clone();
        let mut tab = pane.clone();
        tab.id = format!("tab{i}");
        tab.workspace_id = ws.id.clone();
        tab.resource_id = Some(session.id.clone());
        let mut project = project.clone();
        project.id = ws.project_id.clone();
        nav.sessions.push(session);
        nav.workspaces.push(ws);
        nav.panes.push(tab);
        nav.projects.push(project);
    }
    let mut targets: Vec<_> = nav.sessions[..VISIBLE]
        .iter()
        .map(|s| (connection, s.id.as_str()))
        .collect();
    targets.extend([(connection, "S0"), (connection, "missing")]);
    let sources = [("desk", &desk, &nav)];
    COST.set(Cost::default());
    let families = AgentFamilies::new(&sources, &[], &targets);
    let shared = families.clone();
    assert!(Rc::ptr_eq(&families.0, &shared.0));
    for (i, &(connection, id)) in targets[..VISIBLE].iter().enumerate() {
        let family = shared.get("desk", connection, id).unwrap();
        assert!(family.parent.is_none());
        if i < CHILDREN {
            assert_eq!(family.children.len(), 1);
            assert_eq!(family.children[0].mark == Mark::Waiting, i == CHILDREN - 1);
            assert_eq!(
                family.children[0].route.target,
                Target::Workspace(format!("w{}", i + VISIBLE))
            );
        } else {
            assert!(family.children.is_empty());
        }
    }
    assert!(
        families
            .get("desk", connection, &nav.sessions[VISIBLE].id)
            .is_none()
    );
    assert_eq!(
        COST.get(),
        Cost {
            fleets: 1,
            sessions: TOTAL,
            projects: TOTAL,
            panes: TOTAL,
            workspaces: TOTAL,
            links: TOTAL,
            families: VISIBLE,
            children: CHILDREN,
        }
    );
    COST.set(Cost::default());
    let empty = AgentFamilies::new(&sources, &[], &[]);
    assert!(empty.get("desk", connection, "s0").is_none());
    assert_eq!(COST.get(), Cost::default());
}

#[test]
fn same_session_ids_on_different_machines_keep_distinct_parents_and_waiting_marks() {
    let (desk, peer) = (client(), client());
    let (local, remote) = (desk.connection_id(), peer.connection_id());
    let families = {
        let mut working = chat("working", "");
        working.created_by_agent_machine_id = Some("Desk".into());
        working.sidebar_state = "inProgress".into();
        let mut wrong_case = chat("wrong", "");
        wrong_case.created_by_agent_machine_id = Some("DESK".into());
        let first = Navigation {
            sessions: vec![chat("root", "first"), working, wrong_case],
            ..Default::default()
        };
        let second = Navigation {
            sessions: vec![chat("ROOT", "second")],
            ..Default::default()
        };
        AgentFamilies::new(
            &[("desk", &desk, &first), ("Desk", &peer, &second)],
            &[],
            &[(local, "ROOT"), (remote, "root"), (local, "working")],
        )
    };
    let first = families.get("desk", local, "root").unwrap();
    let second = families.get("Desk", remote, "ROOT").unwrap();
    assert!(families.get("Desk", local, "root").is_none());
    assert!(families.get("desk", remote, "root").is_none());
    assert_eq!(first.children.len(), 1);
    assert_eq!(first.children[0].route.client.connection_id(), remote);
    assert!(first.children[0].mark == Mark::Waiting);
    assert_eq!(second.children.len(), 1);
    assert_eq!(second.children[0].route.id, "working");
    let mut inspector = Agents::default();
    assert!(inspector.apply(Some(second), true));
    let parent = inspector.parent.as_ref().unwrap();
    assert_eq!(parent.route.client.connection_id(), local);
    assert!(parent.mark == Mark::Harness);
    assert!(!inspector.apply(Some(second), true));
    assert!(inspector.apply(None, true));
    assert!(inspector.parent.is_none() && inspector.children.is_empty());
}

#[test]
fn an_isolated_inspected_chat_still_requires_a_unique_live_debug_identity() {
    let desk = client();
    let connection = desk.connection_id();
    let mut nav = Navigation {
        sessions: vec![chat("root", "initial")],
        ..Default::default()
    };
    let families = AgentFamilies::new(&[("desk", &desk, &nav)], &[], &[(connection, "ROOT")]);
    let owner = &families.get("desk", connection, "root").unwrap().owner;
    assert!(owner.matches(&nav));
    nav.sessions.push(chat("ROOT", "duplicate"));
    assert!(!owner.matches(&nav));
    nav.sessions.pop();
    nav.sessions[0].server_id = Some("Desk".into());
    assert!(!owner.matches(&nav));
    nav.sessions[0].server_id = Some("desk".into());
    assert!(owner.matches(&nav));
    nav.sessions[0].is_archived = true;
    assert!(!owner.matches(&nav));
    nav.sessions[0].is_archived = false;
    nav.sessions[0].created_at = "replacement".into();
    assert!(!owner.matches(&nav));
}

#[test]
fn a_cyclic_worker_never_marks_its_parent_waiting_for_an_unrelated_branch() {
    let desk = client();
    let connection = desk.connection_id();
    let mut root = chat("root", "");
    root.created_by_agent_id = Some("worker".into());
    let mut worker = chat("worker", "");
    worker.sidebar_state = "inProgress".into();
    let mut nav = Navigation {
        sessions: vec![root, worker, chat("branch", "")],
        ..Default::default()
    };
    let load = |nav: &Navigation| {
        AgentFamilies::new(
            &[("desk", &desk, nav)],
            &[],
            &[
                (connection, "root"),
                (connection, "worker"),
                (connection, "branch"),
            ],
        )
    };
    let cyclic = load(&nav);
    let root = cyclic.get("desk", connection, "root").unwrap();
    assert!(root.parent.is_none());
    assert_eq!(root.children.len(), 1);
    assert_eq!(root.children[0].route.id, "branch");
    let worker = cyclic.get("desk", connection, "worker").unwrap();
    assert!(worker.parent.is_none() && worker.children.is_empty());
    let branch = cyclic.get("desk", connection, "branch").unwrap();
    assert!(branch.parent.as_ref().unwrap().mark == Mark::Harness);
    nav.sessions[0].created_by_agent_id = None;
    let resolved = load(&nav);
    let branch = resolved.get("desk", connection, "branch").unwrap();
    assert!(branch.parent.as_ref().unwrap().mark == Mark::Waiting);
}

#[test]
fn ambiguous_navigation_rows_hide_only_the_affected_relative() {
    let desk = client();
    let connection = desk.connection_id();
    let mut child = chat("child", "");
    child.project_id = "child-project".into();
    let mut home = workspace("CHILD");
    home.project_id = child.project_id.clone();
    let mut nav = Navigation {
        sessions: vec![chat("root", ""), child, chat("other", "")],
        projects: vec![
            serde_json::from_value(json!({
                "id":"child-project", "name":"Child", "locations":[]
            }))
            .unwrap(),
        ],
        workspaces: vec![home],
        panes: vec![
            serde_json::from_value(json!({
                "id":"pane","workspaceId":"WORKSPACE","title":"Tab","providerId":"codevisor",
                "paneType":"chat","resourceKind":"session","resourceId":"child",
                "resourceServerId":"desk","revision":1,"createdAt":""
            }))
            .unwrap(),
        ],
        ..Default::default()
    };
    let children = |nav: &Navigation| {
        let families = AgentFamilies::new(&[("desk", &desk, nav)], &[], &[(connection, "root")]);
        families
            .get("desk", connection, "root")
            .unwrap()
            .children
            .iter()
            .map(|child| child.route.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(children(&nav), ["child", "other"]);
    let mut pane = nav.panes[0].clone();
    pane.resource_id = Some("CHILD".into());
    nav.panes.push(pane);
    assert_eq!(children(&nav), ["other"]);
    nav.panes.pop();
    let mut home = nav.workspaces[0].clone();
    home.id = "another".into();
    nav.workspaces.push(home);
    assert_eq!(children(&nav), ["other"]);
    nav.workspaces[1].main_session_id = None;
    nav.workspaces[1].id = "WORKSPACE".into();
    assert_eq!(children(&nav), ["other"]);
    nav.workspaces.pop();
    let mut project = nav.projects[0].clone();
    project.id = "CHILD-PROJECT".into();
    nav.projects.push(project);
    assert_eq!(children(&nav), ["other"]);
    nav.projects.pop();
    assert_eq!(children(&nav), ["child", "other"]);
}
