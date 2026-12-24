use super::*;
use serde_json::json;

fn draft() -> PendingSnapshot {
    PendingSnapshot {
        title: "Example".into(),
        project: Some("checkout".into()),
        project_name: Some("Repository".into()),
        scope: Some("owner".into()),
        workspace: "work".into(),
        session: Some("chat".into()),
        status: "Resume draft",
        busy: false,
    }
}

fn navigation() -> Navigation {
    let mut nav = Navigation::default();
    nav.workspaces.push(
        serde_json::from_value(json!({
            "id":"WORK","name":"First","projectId":"checkout","handle":"first","serverId":"machine",
            "isArchived":false,"createdAt":"","mainSessionId":"CHAT"
        }))
        .unwrap(),
    );
    nav
}

#[test]
fn early_workspace_echo_replaces_only_the_matching_machine_project_and_main_session() {
    let mut nav = navigation();
    let mut pending = draft();
    assert_eq!(
        matching_workspace(&pending, "machine", &nav).as_deref(),
        Some("WORK")
    );
    assert!(matching_workspace(&pending, "other", &nav).is_none());
    pending.project = Some("unrelated".into());
    assert!(matching_workspace(&pending, "machine", &nav).is_none());
    pending = draft();
    pending.session = Some("different-chat".into());
    assert!(matching_workspace(&pending, "machine", &nav).is_none());
    pending.session = None;
    assert!(matching_workspace(&pending, "machine", &nav).is_none());
    nav.workspaces[0].is_archived = true;
    assert!(matching_workspace(&draft(), "machine", &nav).is_none());
}

#[test]
fn a_foreign_guest_with_the_same_session_id_does_not_consume_a_pending_row() {
    let mut nav = navigation();
    nav.panes.push(serde_json::from_value(json!({
        "id":"p","workspaceId":"work","providerId":"codevisor","paneType":"chat","title":"First",
        "resourceKind":"session","resourceId":"chat","resourceServerId":"guest","createdAt":"","revision":1
    })).unwrap());
    assert!(matching_workspace(&draft(), "machine", &nav).is_none());
}
