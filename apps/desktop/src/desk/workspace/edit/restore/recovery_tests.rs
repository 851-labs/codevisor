use super::*;

#[test]
fn missing_git_or_folder_has_actionable_recovery_without_exposing_an_executable_path() {
    let failed = |status: u16, message: &str| {
        failure(
            &desktop_core::ServerError {
                status: status.to_string().parse().unwrap(),
                message: message.to_string(),
            }
            .into(),
        )
    };
    for message in [
        "spawn /usr/bin/git ENOENT",
        r"spawn C:\Program Files\Git\bin\git.exe ENOENT",
        "spawn git ENOENT",
    ] {
        let result = failed(422, message);
        assert!(result.contains("project folder") && result.contains("Git"));
        assert!(!result.contains("ENOENT"));
    }
    assert!(failed(403, "Permission denied").contains("Permission denied"));
    assert!(failed(422, "The branch already exists.").contains("branch already exists"));
}

#[test]
fn an_incomplete_restore_is_reported_once_on_either_side_of_the_navigation_update() {
    for arrived in [false, true] {
        let mut nav = crate::desk::archived::archived_helper();
        let ws = nav.workspaces[1].clone();
        let pending = Restores::default();
        let warning = |nav: &Navigation| {
            pending.incomplete(nav, &ws.server_id, &ws.id, &ws.project_id, &ws.created_at)
        };
        assert!(warning(&nav).is_none());
        let attempt = pending.watch(&ws);
        if arrived {
            nav.workspaces[1].is_archived = false;
            nav.workspaces[1].root_directory = Some("/renamed".into());
        }
        assert_eq!(warning(&nav).as_ref(), Some(&ws.name));
        assert!(warning(&nav).is_none());
        assert!(!pending.finish(&attempt));
    }
}

#[test]
fn a_case_colliding_workspace_is_never_a_restore_target() {
    let mut nav = crate::desk::archived::archived_helper();
    let (edit, bot) = super::tests::target(&nav);
    let mut duplicate = edit.workspace.clone();
    duplicate.id.make_ascii_uppercase();
    nav.workspaces.push(duplicate);
    assert!(!edit.can_restore(&nav, "home", &[bot]));
}

#[test]
fn an_old_callback_cannot_retire_another_restore_or_duplicate_a_failure() {
    let nav = crate::desk::archived::archived_helper();
    let ws = &nav.workspaces[1];
    let archives = super::super::Archives::default();
    let pending = &archives.restores;
    let old = pending.watch(ws);
    let lease = archives.begin(&ws.id).unwrap();
    assert!(!pending.finish(&old));
    let current = pending.watch(ws);
    assert!(archives.begin(&ws.id).is_err());
    assert!(!pending.finish(&old));
    drop(lease);
    assert!(pending.finish(&current));
    assert!(!pending.finish(&current));
    assert!(
        pending
            .incomplete(&nav, &ws.server_id, &ws.id, &ws.project_id, &ws.created_at)
            .is_none()
    );
}

#[test]
fn another_clients_restore_cannot_match_the_previous_archive() {
    let mut nav = crate::desk::archived::archived_helper();
    let archives = super::super::Archives::default();
    let ws = nav.workspaces[1].clone();
    let attempt = archives.restores.watch(&ws);
    nav.workspaces[1].is_archived = false;
    nav.workspaces[1].archived_at = None;
    archives.reconcile_restores(&nav);
    nav.workspaces[1].is_archived = true;
    nav.workspaces[1].archived_at = Some("again".into());
    archives.reconcile_restores(&nav);
    nav.workspaces[1].is_archived = false;
    nav.workspaces[1].archived_at = None;
    archives.reconcile_restores(&nav);
    assert!(
        archives
            .restores
            .incomplete(&nav, &ws.server_id, &ws.id, &ws.project_id, &ws.created_at)
            .is_none()
    );
    assert!(!archives.restores.finish(&attempt));
}

#[test]
fn rolling_back_while_the_patch_is_in_flight_still_reports_the_http_error() {
    let mut nav = crate::desk::archived::archived_helper();
    let archives = super::super::Archives::default();
    let ws = &nav.workspaces[1];
    let lease = archives.begin(&ws.id).unwrap();
    let attempt = archives.restores.watch(ws);
    nav.workspaces[1].archived_at = Some("rollback".into());
    archives.reconcile_restores(&nav);
    drop(lease);
    assert!(archives.restores.finish(&attempt));
}

#[test]
fn incomplete_restore_requires_the_original_owner_and_a_single_matching_workspace() {
    let mut nav = crate::desk::archived::archived_helper();
    let ws = nav.workspaces[1].clone();
    let pending = Restores::default();
    let attempt = pending.watch(&ws);
    let warning = |nav: &Navigation| {
        pending.incomplete(nav, &ws.server_id, &ws.id, &ws.project_id, &ws.created_at)
    };
    assert!(
        pending
            .incomplete(&nav, "other", &ws.id, &ws.project_id, &ws.created_at)
            .is_none()
    );
    assert!(
        pending
            .incomplete(&nav, &ws.server_id, &ws.id, "other", &ws.created_at)
            .is_none()
    );
    assert!(
        pending
            .incomplete(&nav, &ws.server_id, &ws.id, &ws.project_id, "later")
            .is_none()
    );
    nav.workspaces[1].archived_at = Some("again".into());
    assert!(warning(&nav).is_none());
    nav.workspaces[1] = ws.clone();
    nav.workspaces.push(ws.clone());
    assert!(warning(&nav).is_none());
    nav.workspaces.pop();
    nav.workspaces[1].created_at = "replaced".into();
    assert!(warning(&nav).is_none());
    nav.workspaces.clear();
    assert!(warning(&nav).is_none());
    assert!(pending.finish(&attempt));
}
