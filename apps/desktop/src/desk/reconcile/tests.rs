use super::*;
use serde_json::{from_value, json};

fn workspace(id: &str, bot: bool) -> Navigation {
    let mut nav = Navigation::default();
    nav.projects.push(
        from_value(json!({"id":"PROJECT","name":"Project","isBot":bot,"locations":[]})).unwrap(),
    );
    nav.workspaces.push(
        from_value(json!({
            "id":id,"name":"Home","handle":"chat","projectId":"project","serverId":"host",
            "isArchived":false,"createdAt":"now","mainSessionId":"main"
        }))
        .unwrap(),
    );
    for (pane, server, chat) in [
        ("guest", "other", "main"),
        ("side", "host", "second"),
        ("primary", "host", "main"),
    ] {
        nav.panes.push(from_value(json!({"id":pane,"workspaceId":id,"paneType":"chat","providerId":"codevisor",
            "title":"Chat","createdAt":"now","revision":1,"resourceKind":"session","resourceId":chat,"resourceServerId":server})).unwrap());
    }
    nav
}

#[test]
fn ordinary_tabs_stay_main_first_and_keep_a_non_primary_selection() {
    let mut nav = workspace("code", false);
    let mut layouts = BTreeMap::new();
    reconcile_layouts(&nav, &mut layouts);
    let layout = layouts.get_mut("code").unwrap();
    assert_eq!(layout.tabs.len(), 3);
    assert_eq!(layout.tabs[0].first(), "primary");
    layout.select("side");
    let previous = layout.clone();
    reconcile_layouts(&nav, &mut layouts);
    assert_eq!(layouts["code"], previous);
    nav.panes.clear();
    reconcile_layouts(&nav, &mut layouts);
    assert!(layouts.is_empty());
}

#[test]
fn bot_projects_fold_splits_with_the_local_conversation_first() {
    let nav = workspace("bot", true);
    let mut layouts = BTreeMap::new();
    reconcile_layouts(&nav, &mut layouts);
    let layout = &layouts["bot"];
    assert_eq!(layout.tabs.len(), 1);
    let mut leaves = Vec::new();
    layout.tabs[0].leaves(&mut leaves);
    assert_eq!(leaves, ["primary", "guest", "side"]);
}
