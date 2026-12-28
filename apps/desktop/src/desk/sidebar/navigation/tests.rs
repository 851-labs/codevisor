use super::*;
use crate::{
    desk::sidebar::groups::{
        PAGE,
        tests::{connection, pending},
    },
    layout::Layout,
    profile::ServerState,
};
use desktop_core::{Client, sections::Sections};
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
    nav.workspaces[0].server_id = "mac".into();
    assert!(!row.matches("mac", &nav));
    nav.workspaces[0].server_id = "linux".into();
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
fn selecting_opening_and_closing_tabs_activate_the_owner_but_background_edits_do_not() {
    let (row, mut nav) = fixture();
    let activates = |row: &Row, action| {
        Request {
            row: row.clone(),
            action,
        }
        .activates()
    };
    assert!(activates(&row, Action::Select { keep: false }));
    assert!(activates(&row, Action::NewTab));
    assert!(activates(&row, Action::Close));
    assert!(!activates(&row, Action::Keep));
    assert!(!activates(&row, Action::Pin { was_pinned: false }));
    assert!(!activates(&row, Action::Restore));
    assert!(!activates(&row, Action::CreateSection("Notes".into())));
    let workspace = Row::new(row.at.connection, &nav.workspaces[0], None);
    assert!(!activates(&workspace, Action::Close));
    let sibling = |id: &str| {
        let mut ws = nav.workspaces[0].clone();
        ws.id = id.into();
        Row::new(row.at.connection, &ws, None)
    };
    assert!(!activates(
        &workspace,
        Action::ReorderSibling {
            origin: connection(),
            parent: sibling("parent"),
            anchor: sibling("anchor"),
            after: true,
        },
    ));
    nav.workspaces[0].is_archived = true;
    let archived = Row::new(row.at.connection, &nav.workspaces[0], nav.panes.first());
    assert!(!activates(&archived, Action::Close));
}

#[test]
fn stepping_opens_the_launch_owner_and_skips_replaced_tabs_until_delivery() {
    let (workspace, mut nav) = fixture();
    let mut side = nav.panes[0].clone();
    side.id = "side".into();
    side.resource_id = Some("other".into());
    nav.panes.push(side);
    let mut layout = Layout::default();
    layout.reconcile(["tab", "side"]);
    layout.select("side");
    let index = TabIndex::new(&nav);
    let machine = serde_json::from_value(json!({
        "id":"linux", "name":"Linux", "platform":"linux", "version":"1"
    }))
    .unwrap();
    let sections = Sections::default();
    let state = ServerState::default();
    let destination = |drafts, next| {
        let listing = Listing::build(&nav, &state, &sections, &machine, Some(PAGE), drafts);
        step(&listing, next, |ws| {
            (workspace.at.connection, index.tabs(ws, Some(&layout)))
        })
    };

    let starting = pending("linux", 2);
    let mut interrupted = pending("linux", 1);
    interrupted.workspace = Some("w".into());
    interrupted.busy = false;
    interrupted.status = "Resume draft";
    let drafts = vec![starting.clone(), interrupted.clone()];
    assert!(matches!(destination(drafts.clone(), true),
        Some(Stop::Pending { owner, id }) if owner == starting.owner && id == starting.id));
    assert!(matches!(destination(drafts, false),
        Some(Stop::Pending { owner, id }) if owner == interrupted.owner && id == interrupted.id));

    interrupted.selected = true;
    let drafts = vec![starting.clone(), interrupted];
    assert!(matches!(
        destination(drafts.clone(), true),
        Some(Stop::NewChat)
    ));
    assert!(matches!(destination(drafts, false),
        Some(Stop::Pending { owner, id }) if owner == starting.owner && id == starting.id));
    assert!(matches!(destination(vec![starting], false),
        Some(Stop::Workspace(row)) if row.at == workspace.at && row.pane_id() == Some("side")));
}

#[test]
fn archived_helper_actions_require_the_original_workspace_and_main_session() {
    let (row, _) = fixture();
    let mut nav = crate::desk::archived::archived_helper();
    let archived = Row::new(row.at.connection, &nav.workspaces[1], None);
    assert!(archived.matches("home", &nav));
    assert!(!archived.matches("peer", &nav));
    nav.workspaces[1].main_session_id = Some("another".into());
    assert!(!archived.matches("home", &nav));
    nav.workspaces[1].main_session_id = Some("session".into());
    nav.workspaces[1].is_archived = false;
    assert!(!archived.matches("home", &nav));
}

#[test]
fn row_controls_cannot_act_on_a_new_workspace_with_a_reused_id() {
    let (row, mut nav) = fixture();
    let target = Row::new(row.at.connection, &nav.workspaces[0], None);
    nav.workspaces[0].name = "A live rename".into();
    assert!(target.matches("linux", &nav));
    nav.workspaces[0].created_at = "later".into();
    assert!(!target.matches("linux", &nav));
    assert!(!row.matches("linux", &nav));
}
