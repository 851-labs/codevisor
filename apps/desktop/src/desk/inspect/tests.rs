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

#[test]
fn opening_a_file_preserves_the_chat_checkout_when_workspace_and_chat_directories_differ() {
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
    let root = |id| nav.directory(&ws, inspected_chat(&nav, &ws, nav.pane(id)));
    assert_eq!(root("primary"), Some("/chat"));
    assert_eq!(root("doc"), Some("/chat"));
    assert_eq!(root("side"), Some("/branch"));
    assert_eq!(root("missing"), Some("/chat"));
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
