use super::*;
use crate::{desk::runner::tests::navigation, layout::LocalTab};

#[test]
fn a_pending_archive_blocks_the_last_pane_before_window_confirmation() {
    let mut nav = navigation();
    let workspace = &nav.workspaces[0];
    nav.panes = vec![LocalTab::placeholder(workspace).pane()];
    let request =
        |pending: &str| workspace_for_close(&nav, nav.panes.iter(), |_| false, |id| id == pending);

    assert!(request("another").is_some());
    assert!(request(&workspace.id).is_none());
}

#[test]
fn a_split_confirmation_rechecks_the_workspace_and_every_opening_tab() {
    let mut nav = navigation();
    let workspace = &nav.workspaces[0];
    let blank = LocalTab::with_id(&workspace.id, "blank".into()).pane();
    nav.panes.push(blank);
    let targets = nav.panes[1..]
        .iter()
        .map(|pane| CloseTarget {
            pane: pane.clone(),
            stop: None,
        })
        .collect::<Vec<_>>();
    let resolve = |pending: Option<&str>, reserved: Option<&str>| {
        workspace_for_close(
            &nav,
            targets.iter().map(|target| &target.pane),
            |id| reserved == Some(id),
            |id| pending == Some(id),
        )
    };

    assert!(resolve(None, None).is_some());
    assert!(resolve(Some(&workspace.id), None).is_none());
    assert!(resolve(None, Some("blank")).is_none());
}

#[test]
fn confirmation_never_closes_the_main_chat_or_a_replaced_resource() {
    let mut ws: desktop_core::navigation::Workspace = serde_json::from_value(json!({
        "id":"w","projectId":"p","serverId":"host","name":"Workspace","handle":"dev","createdAt":"",
        "isArchived":false,"mainSessionId":"main"
    }))
    .unwrap();
    let side:Pane=serde_json::from_value(json!({
        "id":"tab","workspaceId":"w","title":"Chat","providerId":"codevisor","paneType":"chat",
        "revision":1,"createdAt":"","resourceKind":"session","resourceId":"side","resourceServerId":"host"
    })).unwrap();
    assert!(can_close(&ws, &side, &side));
    let mut replacement = side.clone();
    replacement.created_at = "new".into();
    assert!(!can_close(&ws, &side, &replacement));
    let mut other = side.clone();
    other.resource_server_id = Some("elsewhere".into());
    assert!(!can_close(&ws, &side, &other));
    other = side.clone();
    other.resource_kind = None;
    assert!(!can_close(&ws, &side, &other));
    other = side.clone();
    other.resource_id = Some("main".into());
    assert!(!can_close(&ws, &other, &other));
    ws.is_archived = true;
    assert!(!can_close(&ws, &side, &side));
    ws.is_archived = false;
    ws.id = "other".into();
    assert!(!can_close(&ws, &side, &side));
}

#[test]
fn closing_a_split_cannot_cancel_a_new_turn_or_a_reconnected_guest() {
    let owner = || {
        Stop::capture(
        desktop_core::Client::new("http://127.0.0.1:3000", None).unwrap(),
        serde_json::from_value(json!({"id":"s","projectId":"p","title":"Chat","harnessId":"h","serverId":"linux","createdAt":"start","sidebarState":"inProgress"})).unwrap()
    ).unwrap()
    };
    let guest = owner();
    let pane: Pane = serde_json::from_value(json!({
        "id":"tab","workspaceId":"w","title":"Chat","providerId":"codevisor","paneType":"chat",
        "revision":1,"createdAt":"","resourceKind":"session","resourceId":"s","resourceServerId":"linux"
    })).unwrap();
    let mut target = CloseTarget {
        pane,
        stop: Some(guest.clone()),
    };
    assert!(target.matches(Some(&guest.clone())));
    assert!(!target.matches(Some(&owner())));
    assert!(!target.matches(None));
    target.stop = None;
    assert!(!target.matches(Some(&guest)));
    assert!(target.matches(None));
}

#[test]
fn closing_an_agent_owned_chat_does_not_interrupt_its_owner() {
    let mut session = serde_json::from_value(json!({
        "id":"chat","projectId":"project","title":"Chat", "harnessId":"harness",
        "createdAt":"", "sidebarState":"inProgress", "createdByAgentId":"owner"
    }))
    .unwrap();
    assert!(!working_chat(&session));
    session.is_detached = true;
    assert!(working_chat(&session));
    session.is_detached = false;
    session.created_by_agent_id = None;
    assert!(working_chat(&session));
    session.sandbox_suspended = true;
    assert_eq!(session.display_state(), "idle");
    assert!(working_chat(&session));
    session.sidebar_state = "idle".into();
    assert!(!working_chat(&session));
}
