use super::*;
use crate::desk::runner::tests::navigation;

fn capture(nav: &Navigation) -> RunnerChat {
    RunnerChat::capture(nav, "dev", &nav.workspaces[0].id, &nav.panes[1].id).unwrap()
}

#[test]
fn the_side_chat_reopens_on_a_verified_replacement_even_after_a_rename() {
    let mut nav = navigation();
    let expected = capture(&nav);
    assert_eq!(expected.session, nav.sessions[1].id);
    nav.projects[0].locations[0].server_id = "after".into();
    nav.workspaces[0].server_id = "after".into();
    for session in &mut nav.sessions {
        session.server_id = Some("after".into());
        session.title = "changed".into();
    }
    assert_eq!(expected.listed(&nav, "after"), RunnerChatState::Selected);
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Rejected);
}

#[test]
fn recovery_can_request_existing_history_only_while_the_entire_session_is_absent() {
    let mut nav = navigation();
    let expected = capture(&nav);
    nav.panes.pop();
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Rejected);
    nav.sessions.pop();
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Missing);
    nav.workspaces[0].is_archived = true;
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Rejected);
    nav.sessions.clear();
    nav.panes.clear();
    nav.workspaces.clear();
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Missing);
}

#[test]
fn same_id_never_restores_a_different_chat_or_an_archived_chat() {
    let mut nav = navigation();
    let expected = capture(&nav);
    nav.sessions[1].is_archived = true;
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Rejected);
    nav.sessions[1].is_archived = false;
    nav.sessions[1].created_at = "later".into();
    nav.panes[1].created_at = "later".into();
    assert_eq!(expected.listed(&nav, "dev"), RunnerChatState::Rejected);
    assert!(!expected.matches(&nav.sessions[1]));
}
