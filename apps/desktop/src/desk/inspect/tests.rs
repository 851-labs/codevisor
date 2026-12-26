use super::*;
use desktop_core::navigation::Checkout;
use serde_json::json;

fn pane(id: &str, kind: &str, checkout: &str) -> Pane {
    serde_json::from_value(json!({
        "id":id, "title":"Tab", "workspaceId":"ws", "providerId":"codevisor",
        "resourceKind":"session","resourceId":id,"paneType":kind,"checkoutId":checkout,
        "revision":1,"createdAt":""
    }))
    .unwrap()
}

pub(super) fn checkout_fixture() -> (Navigation, Workspace) {
    let ws: Workspace = serde_json::from_value(json!({
        "id":"ws","projectId":"project","name":"Example","serverId":"machine",
        "handle":"ws","createdAt":"","isArchived":false,"mainSessionId":"primary",
        "defaultCheckoutId":"default","rootDirectory":"/default"
    }))
    .unwrap();
    let nav = Navigation {
        panes: vec![
            pane("side", "chat", "branch"),
            pane("primary", "chat", "chat"),
            pane("doc", "file", "default"),
            pane("note", "markdown", "default"),
            pane("diff", "review", "default"),
        ],
        checkouts: ["chat", "branch", "default"]
            .into_iter()
            .map(|id| Checkout {
                id: id.into(),
                path: format!("/{id}"),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    (nav, ws)
}

#[test]
fn opening_a_file_preserves_the_chat_checkout_when_workspace_and_chat_directories_differ() {
    let (nav, ws) = checkout_fixture();
    let root = |context: FileContext, id| context.checkout(&nav, &ws, nav.pane(id)).unwrap().root;
    assert_eq!(root(FileContext::Inspector, "primary"), "/chat");
    for id in ["doc", "note", "diff"] {
        assert_eq!(root(FileContext::Document, id), "/default");
        assert_eq!(root(FileContext::Inspector, id), "/chat");
    }
    assert_eq!(root(FileContext::Inspector, "side"), "/branch");
    assert_eq!(root(FileContext::Inspector, "missing"), "/chat");
}

#[test]
fn the_inspector_rejects_a_reassigned_or_retired_checkout_even_with_a_valid_editor() {
    let (mut nav, ws) = checkout_fixture();
    let inspected = |nav: &Navigation| FileContext::Inspector.checkout(nav, &ws, nav.pane("doc"));
    let previous = inspected(&nav).unwrap();
    nav.checkouts[0].project_id = Some("other".into());
    assert!(inspected(&nav).is_none());
    nav.checkouts[0].project_id = Some(ws.project_id.clone());
    nav.checkouts[0].retired_at = Some("2026-01-01".into());
    assert!(inspected(&nav).is_none());
    assert!(!previous.current(&nav, &ws));
    assert!(
        FileContext::Document
            .checkout(&nav, &ws, nav.pane("doc"))
            .is_some()
    );
}

#[test]
fn a_foreign_chat_cannot_choose_a_local_checkout_by_id() {
    let (mut nav, ws) = checkout_fixture();
    let inspected = |nav: &Navigation| FileContext::Inspector.checkout(nav, &ws, nav.pane("doc"));
    nav.panes[1].resource_server_id = Some("guest".into());
    assert_eq!(inspected(&nav).unwrap().root, "/default");
    nav.panes.retain(|p| p.session_id().is_none());
    assert_eq!(inspected(&nav).unwrap().root, "/default");
}

#[test]
fn a_profile_written_before_inspector_tabs_defaults_to_info_without_losing_other_settings() {
    let mut state: crate::profile::ServerState =
        serde_json::from_value(json!({"inspector":true})).unwrap();
    assert!(state.inspector);
    assert_eq!(state.inspector_tab, InspectorTab::Info);
    state.inspector_tab = InspectorTab::Files;
    let saved: crate::profile::ServerState =
        serde_json::from_value(serde_json::to_value(state).unwrap()).unwrap();
    assert_eq!(saved.inspector_tab, InspectorTab::Files);
}
