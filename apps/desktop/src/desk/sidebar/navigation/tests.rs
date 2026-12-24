use super::*;
use desktop_core::Client;
use serde_json::json;

fn fixture() -> (Row, Navigation) {
    let connection = Client::new("http://127.0.0.1:3001", None)
        .unwrap()
        .connection_id();
    let mut nav = Navigation::default();
    nav.projects.push(
        serde_json::from_value(json!({
            "id":"p", "name":"Project", "isBot":false, "locations":[]
        }))
        .unwrap(),
    );
    nav.workspaces.push(
        serde_json::from_value(json!({
            "id":"w", "name":"Project", "handle":"w", "projectId":"p",
            "serverId":"linux", "isArchived":false, "createdAt":""
        }))
        .unwrap(),
    );
    nav.panes.push(
        serde_json::from_value(json!({
            "id":"tab", "workspaceId":"w", "providerId":"codevisor", "paneType":"chat",
            "title":"Guest", "resourceKind":"session", "resourceId":"chat",
            "resourceServerId":"mac", "revision":7, "createdAt":"initial"
        }))
        .unwrap(),
    );
    (
        Row::new(connection, &nav.workspaces[0], nav.panes.first()),
        nav,
    )
}

#[test]
fn menu_actions_cannot_follow_a_replaced_or_moved_workspace() {
    let (row, mut nav) = fixture();
    assert!(row.matches("linux", &nav));
    assert!(!row.matches("mac", &nav));
    nav.workspaces[0].is_archived = true;
    assert!(!row.matches("linux", &nav));
    nav.workspaces[0].is_archived = false;
    nav.workspaces[0].project_id = "other".into();
    assert!(!row.matches("linux", &nav));
    nav.workspaces[0].project_id = "p".into();
    nav.projects[0].is_bot = true;
    assert!(!row.matches("linux", &nav));
}

#[test]
fn changing_activity_keeps_the_menu_but_retargeting_or_recreating_a_tab_invalidates_it() {
    let (row, mut nav) = fixture();
    nav.panes[0].live_title = Some("Working".into());
    assert!(row.matches("linux", &nav));
    nav.panes[0].resource_id = Some("other".into());
    nav.panes[0].revision += 1;
    assert!(!row.matches("linux", &nav));
    nav.panes[0].revision -= 1;
    nav.panes[0].created_at = "new".into();
    assert!(!row.matches("linux", &nav));
    nav.panes.clear();
    assert!(!row.matches("linux", &nav));
}

#[test]
fn background_edits_preserve_the_active_machine() {
    let (row, _) = fixture();
    let activates = |action| {
        Request {
            row: row.clone(),
            action,
        }
        .activates()
    };
    assert!(activates(Action::Select { keep: false }));
    assert!(activates(Action::NewTab));
    assert!(!activates(Action::Keep));
    assert!(!activates(Action::Pin { was_pinned: false }));
    assert!(!activates(Action::Close));
    assert!(!activates(Action::ChangeArchive));
    assert!(!activates(Action::CreateSection("Notes".into())));
}
