use super::{Gap, Target, missing_response};
use desktop_core::{Client, ServerError, navigation::Navigation};
use serde_json::{Value, json};
use std::sync::Arc;

const ID: &str = "647a9285-3426-41b1-ace1-cba227cb810b";
const SIDE: &str = "6a624441-32a0-4d50-9ad8-37ffba69d238";

fn host() -> Navigation {
    serde_json::from_value(json!({
        "eventCursor": 15,
        "projects": [{"id":"project","name":"Sample","locations":[]}],
        "sessions": [],"checkouts":[],
        "workspaces": [{"id":"w","projectId":"project","serverId":"host","name":"Workspace",
            "handle":"dev","createdAt":"","isArchived":false,"mainSessionId":"main"}],
        "panes": [{"id":ID,"workspaceId":"w","title":"Side","providerId":"codevisor",
            "paneType":"chat","revision":1,"createdAt":"one","resourceKind":"session",
            "resourceId":SIDE}]
    }))
    .unwrap()
}

fn client() -> Client {
    Client::new("http://127.0.0.1:56255", None).unwrap()
}

fn target(snapshot: &Navigation) -> Target {
    Target::capture(
        snapshot,
        &snapshot.panes[0],
        "host",
        client().connection_id(),
    )
    .unwrap()
}

#[test]
fn a_late_close_cannot_complete_a_different_reset_even_for_the_same_tab() {
    let t = Arc::new(target(&host()));
    let mut reset = super::Reset {
        target: t.clone(),
        closing: false,
    };
    assert!(!reset.pending(&t));
    reset.closing = true;
    assert!(reset.pending(&t));
    let next = Arc::new((*t).clone());
    assert!(!reset.pending(&next));
}

#[test]
fn a_missing_remote_is_not_proof_that_the_chat_is_gone() {
    let id = client().connection_id();
    assert_eq!(Gap::resolve(false, false, false, id), Some(Gap::Waiting));
    assert_eq!(Gap::resolve(true, false, false, id), Some(Gap::Missing(id)));
    assert_eq!(Gap::resolve(true, true, false, id), None);
    assert_eq!(Gap::resolve(false, true, false, id), None);
}

#[test]
fn unsent_work_always_keeps_its_original_editor_and_delivery_state() {
    let id = client().connection_id();
    for ready in [false, true] {
        assert_eq!(Gap::resolve(ready, false, true, id), None);
    }
}

#[test]
fn the_host_and_guest_routes_must_still_match_the_selection() {
    let mut nav = host();
    nav.panes[0].resource_server_id = Some("guest".into());
    let t = target(&nav);
    assert!(t.matches(&nav, "host", t.owner));
    assert!(!t.matches(&nav, "host", client().connection_id()));
    assert!(!t.matches(&nav, "other", t.owner));
    nav.panes[0].resource_server_id = None;
    assert!(!t.matches(&nav, "host", t.owner));
}

#[test]
fn main_archived_and_bot_workspaces_cannot_be_reset() {
    let mut nav = host();
    let t = target(&nav);
    nav.workspaces[0].main_session_id = Some(SIDE.to_uppercase());
    assert!(!t.matches(&nav, "host", t.owner));
    nav.workspaces[0].main_session_id = Some("main".into());
    nav.workspaces[0].is_archived = true;
    assert!(!t.matches(&nav, "host", t.owner));
    nav.workspaces[0].is_archived = false;
    nav.projects[0].is_bot = true;
    assert!(!t.matches(&nav, "host", t.owner));
}

#[test]
fn a_replacement_or_modified_tab_is_never_closed_by_a_stale_reset() {
    let mut nav = host();
    let t = target(&nav);
    nav.panes[0].revision += 1;
    assert!(!t.matches(&nav, "host", t.owner));
    nav.panes[0].revision -= 1;
    nav.panes[0].created_at = "two".into();
    assert!(!t.matches(&nav, "host", t.owner));
    nav.panes[0].created_at = "one".into();
    nav.panes[0].resource_id = Some("other".into());
    assert!(!t.matches(&nav, "host", t.owner));
    nav.panes[0].resource_id = Some(SIDE.into());
    nav.workspaces[0].project_id = "next".into();
    assert!(!t.matches(&nav, "host", t.owner));
}

#[test]
fn live_responses_permissions_and_server_errors_do_not_confirm_removal() {
    assert!(!missing_response(&Ok(Value::Null)));
    assert!(!missing_response(&Err(anyhow::anyhow!("404"))));
    for code in [401, 403, 404, 409, 429, 503] {
        let failure = ServerError {
            status: code.to_string().parse().unwrap(),
            message: "unavailable".into(),
        };
        assert_eq!(missing_response(&Err(failure.into())), code == 404);
    }
}

#[test]
fn the_authoritative_removal_restores_a_local_blank_once_in_the_same_workspace() {
    let mut nav = host();
    let t = target(&nav);
    assert!(t.replacement(&nav, "host").is_none());
    nav.panes.clear();
    let tab = t.replacement(&nav, "host").unwrap();
    assert_eq!(tab.id, ID);
    assert_eq!(tab.workspace, "w");
    assert!(tab.subagent.is_none());
    let mut tabs = vec![tab];
    crate::layout::LocalTab::project(&mut tabs, &mut nav);
    assert!(crate::layout::LocalTab::is_blank(nav.pane(ID).unwrap()));
    assert!(t.replacement(&nav, "host").is_none());
    nav.panes.clear();
    nav.workspaces[0].is_archived = true;
    assert!(t.replacement(&nav, "host").is_none());
    nav.workspaces.clear();
    assert!(t.replacement(&nav, "host").is_none());
}

#[test]
fn a_reset_keeps_the_middle_tab_selected_and_in_place_after_relaunch() {
    let mut nav = host();
    let t = target(&nav);
    let mut state = crate::profile::ServerState::default();
    let layout = state.layouts.entry("w".into()).or_default();
    layout.reconcile(["first", ID, "last"]);
    layout.select(ID);
    nav.panes.clear();
    assert!(t.restore(&nav, "host", &mut state));
    let mut restored: crate::profile::ServerState =
        serde_json::from_value(serde_json::to_value(state).unwrap()).unwrap();
    let layout = restored.layouts.get_mut("w").unwrap();
    layout.reconcile(["first", "last", ID]);
    assert_eq!(layout.focus, ID);
    assert_eq!(layout.active_index(), 1);
    assert_eq!(restored.local_tabs[0].id, ID);
}

#[test]
fn split_reset_preserves_both_leaves_and_an_unrelated_tab_selected_during_close() {
    let mut nav = host();
    let t = target(&nav);
    let mut state = crate::profile::ServerState::default();
    let layout = state.layouts.entry("w".into()).or_default();
    layout.reconcile(["first", ID, "last"]);
    layout.group(ID, "first", crate::layout::Direction::Right);
    layout.select("last");
    nav.panes.clear();
    assert!(t.restore(&nav, "host", &mut state));
    let layout = state.layouts.get_mut("w").unwrap();
    layout.reconcile(["first", "last", ID]);
    assert_eq!(layout.focus, "last");
    assert_eq!(layout.tabs.len(), 2);
    assert!(layout.tabs[0].contains("first"));
    assert!(layout.tabs[0].contains(ID));
}
