use super::*;
use crate::profile::sidebar::{Chat, Route};
use serde_json::json;

fn navigation() -> Navigation {
    serde_json::from_value(json!({
        "eventCursor":12,
        "projects":[{"id":"project","name":"My project","locations":[]}],
        "workspaces":[{"id":"workspace","serverId":"home","projectId":"project","name":"Notes",
          "mainSessionId":"session","handle":"notes","createdAt":"now","isArchived":false}],
        "panes":[{"id":"main","workspaceId":"workspace","providerId":"codevisor","paneType":"chat","title":"Notes",
          "resourceKind":"session","resourceId":"session","revision":1,"createdAt":"now"},
          {"id":"guest","workspaceId":"workspace","providerId":"codevisor","paneType":"chat",
           "resourceServerId":"peer","resourceKind":"session","resourceId":"session","title":"Other","revision":1,"createdAt":"now"}],
        "sessions":[],"checkouts":[]
    })).unwrap()
}

fn guest(account: &str, device: &str) -> Owner {
    let machine = desktop_core::navigation::Machine {
        id: "peer".into(),
        machine_id: Some("instance".into()),
        name: String::new(),
        platform: String::new(),
        version: String::new(),
        icon: None,
        features: vec![],
    };
    Owner::new(
        &machine,
        Route::Relay {
            account: account.into(),
            device: device.into(),
        },
    )
}

fn selection() -> Workspace {
    Workspace {
        id: "workspace".into(),
        project: "project".into(),
        archived: false,
        chat: Some(Chat {
            session: "session".into(),
            owner: guest("a", "b"),
        }),
    }
}

#[test]
fn an_unresolved_preferred_selection_blocks_later_fallbacks() {
    assert_eq!(
        Candidate::<u8>::Pending.next(|| panic!()),
        Candidate::Pending
    );
    assert_eq!(Candidate::Ready(1).next(|| panic!()), Candidate::Ready(1));
    assert_eq!(
        Candidate::Gone.next(|| Candidate::Ready(1)),
        Candidate::Ready(1)
    );
}

#[test]
fn restoring_a_launch_requires_its_exact_id_and_never_looks_for_a_workspace() {
    let id = Uuid::from_u128(7);
    let mut saved = Code {
        owner: guest("account", "device"),
        workspace: None,
        launch: Some(id),
    };
    let restore = |code: &Code, available| {
        code_target(code, |requested| requested == available, |_| panic!())
    };
    assert_eq!(restore(&saved, id), Candidate::Ready(Target::Launch(id)));
    assert_eq!(restore(&saved, Uuid::from_u128(8)), Candidate::Gone);

    saved.workspace = Some(selection());
    assert_eq!(
        code_target(&saved, |_| panic!(), |_| panic!()),
        Candidate::Gone
    );
}

#[test]
fn home_and_workspace_restoration_ignore_unselected_pending_launches() {
    let mut saved = Code {
        owner: serde_json::from_value(json!({"server":"home","route":"development"})).unwrap(),
        workspace: None,
        launch: None,
    };
    assert_eq!(
        code_target(&saved, |_| panic!(), |_| panic!()),
        Candidate::Ready(Target::Destination(None))
    );
    saved.workspace = Some(selection());
    assert_eq!(
        code_target(&saved, |_| panic!(), |_| Candidate::Pending),
        Candidate::Pending
    );
    let nav = navigation();
    let resolved = code_target(
        &saved,
        |_| panic!(),
        |ws| {
            Candidate::Ready(
                workspace(&nav, &saved.owner.server, ws, Some(&guest("a", "b")), None).unwrap(),
            )
        },
    );
    assert_eq!(
        resolved,
        Candidate::Ready(Target::Destination(Some(Destination {
            workspace: "workspace".into(),
            pane: "guest".into(),
        })))
    );
}

#[test]
fn guest_chat_matches_its_resource_machine_even_when_the_main_session_has_the_same_id() {
    let mut nav = navigation();
    let saved = selection();
    assert_eq!(
        workspace(&nav, "home", &saved, Some(&guest("a", "b")), None)
            .unwrap()
            .pane,
        "guest"
    );
    nav.panes[1].resource_server_id = None;
    let fallback = workspace(&nav, "home", &saved, Some(&guest("a", "b")), None).unwrap();
    assert_eq!(fallback.workspace, "workspace");
    assert_eq!(fallback.pane, "main");
}

#[test]
fn reopening_a_missing_chat_only_restores_its_original_parent() {
    let mut nav = navigation();
    let saved = selection();
    nav.panes[1].workspace_id = "other".into();
    assert_eq!(
        workspace(&nav, "home", &saved, Some(&guest("a", "b")), None)
            .unwrap()
            .pane,
        "main"
    );
    nav.workspaces[0].project_id = "another".into();
    assert!(workspace(&nav, "home", &saved, Some(&guest("a", "b")), None).is_none());
    nav.workspaces.clear();
    assert!(workspace(&nav, "home", &saved, Some(&guest("a", "b")), None).is_none());
}

#[test]
fn a_missing_chat_can_restore_its_empty_active_workspace_before_or_after_picker_projection() {
    let mut nav = navigation();
    let mut saved = selection();
    nav.panes.clear();
    let target = Destination {
        workspace: "workspace".into(),
        pane: String::new(),
    };
    assert_eq!(
        workspace(&nav, "home", &saved, None, None),
        Some(target.clone())
    );
    let picker = crate::layout::LocalTab::placeholder(&nav.workspaces[0]);
    nav.panes.push(picker.pane());
    assert_eq!(
        workspace(&nav, "home", &saved, None, Some(&picker.id)),
        Some(target)
    );
    assert!(workspace(&nav, "other", &saved, None, None).is_none());
    nav.panes.clear();
    saved.archived = true;
    nav.workspaces[0].is_archived = true;
    assert!(workspace(&nav, "home", &saved, None, None).is_none());
    nav.workspaces.clear();
    assert!(workspace(&nav, "home", &saved, None, None).is_none());
}

#[test]
fn archive_and_active_choices_are_distinct_and_validate_the_workspace_server() {
    let mut nav = navigation();
    let mut saved = selection();
    assert!(workspace(&nav, "peer", &saved, None, None).is_none());
    saved.archived = true;
    assert!(workspace(&nav, "home", &saved, Some(&guest("a", "b")), None).is_none());
    nav.workspaces[0].is_archived = true;
    assert!(workspace(&nav, "home", &saved, Some(&guest("a", "b")), None).is_some());
    saved.archived = false;
    assert!(workspace(&nav, "home", &saved, Some(&guest("a", "b")), None).is_none());
}

#[test]
fn bots_require_a_unique_live_home_and_a_local_primary_pane() {
    let mut nav = navigation();
    assert!(bot_workspace(&nav, "home", "session").is_none());
    nav.projects[0].is_bot = true;
    assert!(workspace(&nav, "home", &selection(), None, None).is_none());
    assert_eq!(bot_workspace(&nav, "home", "session").unwrap().pane, "main");
    let mut duplicate = nav.panes[0].clone();
    duplicate.id = "other".into();
    nav.panes.push(duplicate);
    assert!(bot_workspace(&nav, "home", "session").is_none());
    nav.panes.pop();
    nav.workspaces.push(nav.workspaces[0].clone());
    assert!(bot_workspace(&nav, "home", "session").is_none());
    nav.workspaces.pop();
    nav.workspaces[0].is_archived = true;
    assert!(bot_workspace(&nav, "home", "session").is_none());
    nav.workspaces[0].is_archived = false;
    nav.panes.remove(0);
    assert!(bot_workspace(&nav, "home", "session").is_none());
}

#[test]
fn a_replacement_guest_or_stale_layout_cannot_focus_a_foreign_chat() {
    let mut nav = navigation();
    let mut saved = selection();
    for replacement in [None, Some(guest("a", "new")), Some(guest("new", "b"))] {
        let result = workspace(&nav, "home", &saved, replacement.as_ref(), Some("guest")).unwrap();
        assert_eq!(result.pane, "main");
    }
    saved.chat = None;
    assert_eq!(
        workspace(&nav, "home", &saved, None, Some("file"))
            .unwrap()
            .pane,
        ""
    );
    assert_eq!(
        workspace(&nav, "home", &saved, None, Some("guest"))
            .unwrap()
            .pane,
        "main"
    );
    nav.panes.remove(0);
    assert!(workspace(&nav, "home", &saved, None, Some("guest")).is_none());
}

#[test]
fn code_memory_accepts_an_archived_helper_without_claiming_its_bot() {
    let nav = crate::desk::archived::archived_helper();
    let mut saved = Workspace {
        chat: None,
        archived: true,
        ..selection()
    };
    assert_eq!(
        workspace(&nav, "home", &saved, None, None)
            .unwrap()
            .workspace,
        "workspace"
    );
    assert!(workspace(&nav, "other", &saved, None, None).is_none());
    saved.id = "home".into();
    saved.archived = false;
    assert!(workspace(&nav, "home", &saved, None, None).is_none());
}
