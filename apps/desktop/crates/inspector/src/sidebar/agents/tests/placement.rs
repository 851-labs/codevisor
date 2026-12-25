use super::{Agents, Navigation, Target, chat, client, json, workspace};

fn pair() -> Navigation {
    let mut parent = chat("root", "first");
    parent.created_by_agent_id = None;
    let child = chat("helper", "next");
    let mut own = workspace("helper");
    own.id = "second".into();
    Navigation {
        projects: vec![
            serde_json::from_value(json!({
                "id":"project", "name":"Project", "locations":[]
            }))
            .unwrap(),
        ],
        sessions: vec![parent, child],
        workspaces: vec![workspace("root"), own],
        ..Default::default()
    }
}

#[test]
fn placement_follows_each_agents_own_workspace_in_either_direction() {
    let nav = pair();
    let client = client();
    let source = ("desk", &client, &nav);
    let children = Agents::related(source, Some("root"));
    let child = &children.children[0].route;
    let parent = Agents::related(source, Some("helper"))
        .parent
        .unwrap()
        .route;
    assert_eq!(child.workspace_in("desk", &nav).unwrap().id, "second");
    assert_eq!(parent.workspace_in("desk", &nav).unwrap().id, "workspace");
    assert!(parent.workspace_in("peer", &nav).is_none());
    assert!(child.workspace_in("peer", &nav).is_none());
    assert!(children.can_place(child));
}

#[test]
fn placement_rechecks_the_same_workspace_project_session_and_creation() {
    let mut nav = pair();
    let client = client();
    let agents = Agents::related(("desk", &client, &nav), Some("root"));
    let route = &agents.children[0].route;
    assert!(route.workspace_in("desk", &nav).is_some());
    let changes: &[fn(&mut Navigation)] = &[
        |n: &mut Navigation| n.workspaces[1].created_at = "moved".into(),
        |n| n.workspaces[1].server_id = "elsewhere".into(),
        |n| n.workspaces[1].main_session_id = Some("another".into()),
        |n| n.workspaces[1].project_id = "fork".into(),
        |n| n.workspaces[1].is_archived = true,
        |n| n.sessions[1].is_archived = true,
        |n| n.sessions[1].created_at = "later".into(),
        |n| n.sessions[1].workspace_id = Some("workspace".into()),
        |n| n.projects[0].is_bot = true,
        |n| n.projects.clear(),
    ];
    for change in changes {
        change(&mut nav);
        assert!(route.workspace_in("desk", &nav).is_none());
        nav = pair();
    }
}

#[test]
fn a_side_chat_or_pending_or_removed_relationship_cannot_change_placement() {
    let mut nav = pair();
    let client = client();
    let load = |nav: &Navigation| Agents::related(("desk", &client, nav), Some("root"));
    let mut agents = load(&nav);
    let route = agents.children[0].route.clone();
    agents.pending = Some(route.clone());
    assert!(!agents.can_place(&route));
    agents.pending = None;
    nav.workspaces.pop();
    nav.sessions[1].workspace_id = Some("workspace".into());
    assert!(agents.replace(load(&nav)));
    assert!(!agents.can_place(&route));
    let side = &agents.children[0].route;
    assert!(matches!(side.target, Target::Chat { .. }));
    assert!(!agents.can_place(side));
    assert!(side.workspace_in("desk", &nav).is_none());
    assert!(agents.replace(load(&pair())));
    assert!(!agents.can_place(&route));
    assert!(agents.can_place(&agents.children[0].route));
}
