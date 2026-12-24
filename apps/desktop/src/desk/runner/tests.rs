use super::*;
use serde_json::{Value, json};

const PROJECT: &str = "148757da-d1c8-4518-b605-d0df2314849b";
const WORKSPACE: &str = "124b14ab-4d6f-43d7-9e42-d5515bf6f100";
const MAIN: &str = "6525a11c-83b3-44ed-8139-e6c99b2dbeaf";
const SIDE: &str = "a4333eac-42ae-4d19-8691-e0e8332e742c";

pub(in crate::desk) fn navigation() -> Navigation {
    let session = |id: &str| {
        json!({
            "id":id, "workspaceId":WORKSPACE, "projectId":PROJECT,"serverId":"dev",
            "cwd":"/repo","harnessId":"codex","createdAt":"created","title":"Before"
        })
    };
    let pane = |id: &str| {
        json!({
            "id":id,"workspaceId":WORKSPACE,"paneType":"chat","providerId":"codevisor",
            "resourceKind":"session","resourceId":id,"createdAt":"created","revision":1,"title":"Before"
        })
    };
    let body: Value = json!({
        "eventCursor": 5, "projects":[{"id":PROJECT,"name":"Repo",
            "locations":[{"serverId":"dev","folderPath":"/repo"}]}],
        "workspaces":[{"id":WORKSPACE,"serverId":"dev","projectId":PROJECT,"mainSessionId":MAIN,
            "name":"Before","handle":"apple","rootDirectory":"/repo","isArchived":false,"createdAt":"created"}],
        "sessions":[session(MAIN),session(SIDE)], "panes":[pane(MAIN),pane(SIDE)], "checkouts":[]
    });
    serde_json::from_value(body).unwrap()
}

#[test]
fn both_the_workspace_title_and_side_chat_target_existing_runner_sessions() {
    let nav = navigation();
    for id in [MAIN, SIDE] {
        assert_eq!(chat(&nav, "dev", WORKSPACE, id).unwrap().id, id);
    }
    assert!(chat(&nav, "other", WORKSPACE, MAIN).is_none());
    assert!(chat(&nav, "dev", MAIN, MAIN).is_none());
    assert!(chat(&nav, "dev", WORKSPACE, WORKSPACE).is_none());
}

#[test]
fn a_rebound_or_ambiguous_pane_cannot_change_a_managed_chat() {
    let invalid: &[fn(&mut Navigation)] = &[
        |n| n.panes.push(n.panes[0].clone()),
        |n| n.sessions.push(n.sessions[0].clone()),
        |n| n.workspaces.push(n.workspaces[0].clone()),
        |n| n.panes[0].resource_id = Some(SIDE.into()),
        |n| n.panes[0].resource_server_id = Some("other".into()),
        |n| n.sessions[0].server_id = None,
        |n| n.sessions[0].cwd = Some("/different".into()),
        |n| n.sessions[0].workspace_id = None,
        |n| n.sessions[0].project_id = WORKSPACE.into(),
        |n| n.sessions[0].harness_id = "other".into(),
        |n| n.workspaces[0].is_archived = true,
        |n| n.sessions[0].is_archived = true,
        |n| n.panes[0].created_at = "after".into(),
        |n| n.projects[0].locations[0].server_id = "replacement".into(),
    ];
    for mutate in invalid {
        let mut nav = navigation();
        mutate(&mut nav);
        assert!(chat(&nav, "dev", WORKSPACE, MAIN).is_none());
    }
}

#[test]
fn rename_requires_the_original_title_and_an_acknowledgement_for_that_same_chat() {
    let nav = navigation();
    let original = &nav.sessions[0];
    let mut after = original.clone();
    after.title = "After".into();
    assert!(!title_matches(original, &after, "Before"));
    assert!(title_matches(original, &after, "After"));
    assert!(!title_matches(&nav.sessions[1], &after, "After"));
    after.server_id = Some("another".into());
    assert!(!title_matches(original, &after, "After"));
}

#[test]
fn runner_navigation_invalidates_only_the_owner_with_changes_to_the_saved_options() {
    let nav = navigation();
    let prior = &nav.sessions[0];
    let mut next = prior.clone();
    next.title = "New title".into();
    assert!(!settings_changed(prior, &next, "dev"));
    next.config_selections = Some(serde_json::from_value(json!({"speed":"fast"})).unwrap());
    assert!(settings_changed(prior, &next, "dev"));
    assert!(settings_changed(&next, prior, "dev"));
    assert!(!settings_changed(&next, &next, "dev"));
    assert!(!settings_changed(prior, &next, "other"));
    assert!(!settings_changed(&nav.sessions[1], &next, "dev"));
    next.workspace_id = Some(SIDE.into());
    assert!(!settings_changed(prior, &next, "dev"));
}
