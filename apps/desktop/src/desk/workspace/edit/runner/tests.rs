use super::{RunnerArchive, WORKING, runner::tests::navigation};

#[test]
fn runner_archive_rejects_an_active_side_chat_even_if_the_main_chat_is_idle() {
    let mut nav = navigation();
    let ws = &nav.workspaces[0];
    assert!(RunnerArchive::capture(&nav, "dev", ws).is_ok());
    nav.sessions[1].sidebar_state = "inProgress".into();
    assert_eq!(
        RunnerArchive::capture(&nav, "dev", ws)
            .err()
            .unwrap()
            .to_string(),
        WORKING
    );
}

#[test]
fn a_replaced_runner_or_different_checkout_invalidates_archive() {
    let mut nav = navigation();
    let ws = nav.workspaces[0].clone();
    assert!(RunnerArchive::capture(&nav, "other", &ws).is_err());
    nav.workspaces[0].root_directory = Some("/new".into());
    nav.projects[0].locations[0].folder_path = "/new".into();
    for session in &mut nav.sessions {
        session.cwd = Some("/new".into());
    }
    assert!(RunnerArchive::capture(&nav, "dev", &nav.workspaces[0]).is_ok());
    assert!(RunnerArchive::capture(&nav, "dev", &ws).is_err());
}

#[test]
fn the_whole_session_set_is_bound_across_remote_checks() {
    let mut nav = navigation();
    let ws = nav.workspaces[0].clone();
    let scope = RunnerArchive::capture(&nav, "dev", &ws).unwrap();
    nav.sessions.reverse();
    assert!(RunnerArchive::capture(&nav, "dev", &ws).unwrap() == scope);
    nav.sessions[0].created_at = "replacement".into();
    assert!(RunnerArchive::capture(&nav, "dev", &ws).unwrap() != scope);
    nav.sessions.remove(0);
    assert!(RunnerArchive::capture(&nav, "dev", &ws).unwrap() != scope);
}

#[test]
fn ambiguous_or_guest_sessions_never_authorize_sandbox_removal() {
    let mut nav = navigation();
    let ws = &nav.workspaces[0];
    nav.sessions[1].server_id = Some("different".into());
    assert!(RunnerArchive::capture(&nav, "dev", ws).is_err());
    nav.sessions[1] = nav.sessions[0].clone();
    nav.sessions[1].id.make_ascii_uppercase();
    assert!(RunnerArchive::capture(&nav, "dev", ws).is_err());
    nav.sessions.pop();
    nav.panes.clear();
    assert!(RunnerArchive::capture(&nav, "dev", ws).is_err());
}
