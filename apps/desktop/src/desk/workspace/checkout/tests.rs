use super::*;
use desktop_inspector::WorkspaceChange;
use serde_json::json;

fn pair() -> (Navigation, Workspace) {
    let ws = serde_json::from_value(json!({
        "id":"ws", "projectId":"project","name":"Review","serverId":"mac","handle":"ws",
        "isArchived":false,"createdAt":"","defaultCheckoutId":"main","rootDirectory":"/main"
    }))
    .unwrap();
    let mut nav = Navigation::default();
    for id in ["main", "side"] {
        nav.checkouts.push(
            serde_json::from_value(json!({
                "id":id, "serverId":"mac","projectId":"project","path":format!("/{id}")
            }))
            .unwrap(),
        );
        nav.panes.push(serde_json::from_value(json!({
            "id":id, "workspaceId":"ws","title":id,"checkoutId":id,"paneType":"chat","providerId":"codevisor",
            "resourceKind":"session","resourceId":id,"revision":1,"createdAt":""
        })).unwrap());
    }
    (nav, ws)
}

#[test]
fn changes_use_the_workspace_while_a_chat_can_open_its_own_copy() {
    let (nav, ws) = pair();
    let main = Checkout::workspace(&nav, &ws).unwrap();
    let other = Checkout::at(&nav, &ws, nav.pane("side")).unwrap();
    assert!(main.current(&nav, &ws) && other.current(&nav, &ws));
    assert_eq!(main.id.as_deref(), Some("main"));
    assert_eq!(other.id.as_deref(), Some("side"));
    for action in [
        WorkspaceChange::Edit("x/A.txt".into()),
        WorkspaceChange::Diff("x/A.txt".into()),
    ] {
        assert_eq!(action.path(&main.root).as_deref(), Some("/main/x/A.txt"));
    }
    assert_eq!(
        FilePane::resolve_path(&other.root, "x/A.txt"),
        "/side/x/A.txt"
    );
}

#[test]
fn stale_panels_cannot_follow_a_moved_or_retired_checkout() {
    let (mut nav, mut ws) = pair();
    let side = Checkout::at(&nav, &ws, nav.pane("side")).unwrap();
    let main = Checkout::workspace(&nav, &ws).unwrap();
    nav.checkouts[1].path = "/other".into();
    assert!(!side.current(&nav, &ws));
    nav.checkouts[0].retired_at = Some("yesterday".into());
    assert!(!main.current(&nav, &ws));
    nav.checkouts[0].retired_at = None;
    ws.root_directory = Some("/different".into());
    assert!(Checkout::workspace(&nav, &ws).is_none());
    ws.root_directory = Some("/main".into());
    ws.is_archived = true;
    assert!(Checkout::workspace(&nav, &ws).is_none());
}

#[test]
fn ambiguous_foreign_or_unmounted_checkouts_do_not_supply_an_editor() {
    let (mut nav, ws) = pair();
    let side = Checkout::at(&nav, &ws, nav.pane("side")).unwrap();
    nav.checkouts.push(nav.checkouts[0].clone());
    assert!(Checkout::workspace(&nav, &ws).is_none());
    nav.checkouts[1].project_id = Some("other".into());
    assert!(!side.current(&nav, &ws));
    nav.checkouts[1].project_id = Some("project".into());
    nav.checkouts[1].server_id = Some("peer".into());
    assert!(!side.current(&nav, &ws));
    nav.checkouts[1].server_id = Some("mac".into());
    nav.panes[1].resource_server_id = Some("peer".into());
    assert!(!side.current(&nav, &ws));
    nav.panes.pop();
    assert!(!side.current(&nav, &ws));
}

#[test]
fn git_tilde_directories_open_inside_the_checkout_on_the_owning_machine() {
    for (root, expected) in [
        ("/repo", "/repo/~/config"),
        ("~/repo", "~/repo/~/config"),
        (r"C:\repo", r"C:\repo\~\config"),
        (r"\\peer\share", r"\\peer\share\~\config"),
    ] {
        for change in [
            WorkspaceChange::Edit("~/config".into()),
            WorkspaceChange::Diff("~/config".into()),
        ] {
            assert_eq!(change.path(root).as_deref(), Some(expected));
        }
    }
}

#[test]
fn git_entries_cannot_replace_the_checkout_or_traverse_to_a_sibling() {
    for input in [
        "",
        "..",
        "../side/file",
        "/other",
        "C:/other",
        "a/../../file",
        "~/../outside",
        "~/.git/config",
        ".git/config",
        "bad\0name",
    ] {
        assert_eq!(WorkspaceChange::Edit(input.into()).path("/main"), None);
    }
    for input in [
        r"..\side\a",
        r"\\host\share",
        r"ads:stream",
        ".Git/config",
        "src./file",
    ] {
        assert_eq!(WorkspaceChange::Diff(input.into()).path(r"C:\work"), None);
    }
    assert_eq!(
        WorkspaceChange::Edit("src/file.rs".into())
            .path(r"C:\work")
            .as_deref(),
        Some(r"C:\work\src\file.rs")
    );
}

#[test]
fn replacing_the_workspace_default_or_origin_invalidates_an_in_flight_open() {
    let (mut nav, mut ws) = pair();
    let main = Checkout::workspace(&nav, &ws).unwrap();
    let side = Checkout::at(&nav, &ws, nav.pane("side")).unwrap();
    ws.default_checkout_id = Some("side".into());
    ws.root_directory = Some("/side".into());
    assert!(!main.current(&nav, &ws));
    assert!(side.current(&nav, &ws));
    nav.panes[1].checkout_id = Some("main".into());
    assert!(!side.current(&nav, &ws));
}
