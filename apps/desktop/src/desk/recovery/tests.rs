use super::*;
use crate::desk::runner::tests::navigation;

fn capture(nav: &Navigation) -> Option<Binding> {
    Binding::capture(nav, "dev", &nav.panes[1])
}

#[test]
fn a_rename_keeps_the_interrupted_side_chat_but_reassignment_cannot_take_its_message() {
    let mut nav = navigation();
    let expected = capture(&nav).unwrap();
    nav.sessions[1].title = "Renamed elsewhere".into();
    nav.workspaces[0].name = "New name".into();
    assert!(capture(&nav).unwrap() == expected);
    assert!(Binding::capture(&nav, "dev", &nav.panes[0]).unwrap() != expected);
    nav.sessions[1].created_at = "later".into();
    assert!(capture(&nav).unwrap() != expected);
    nav.sessions[1].created_at = expected.created.clone();
    nav.panes[1].created_at = "new".into();
    assert!(capture(&nav).unwrap() != expected);
    nav.sessions[1].server_id = Some("other".into());
    assert!(capture(&nav).is_none());
}

#[test]
fn ambiguous_archived_bot_and_guest_destinations_are_not_disconnect_targets() {
    for change in [
        |n: &mut Navigation| n.sessions.push(n.sessions[1].clone()),
        |n: &mut Navigation| n.panes.push(n.panes[1].clone()),
        |n: &mut Navigation| n.workspaces.push(n.workspaces[0].clone()),
        |n: &mut Navigation| n.projects.push(n.projects[0].clone()),
        |n: &mut Navigation| n.sessions[1].is_archived = true,
        |n: &mut Navigation| n.workspaces[0].is_archived = true,
        |n: &mut Navigation| n.projects[0].is_bot = true,
        |n: &mut Navigation| n.panes[1].resource_server_id = Some("other".into()),
        |n: &mut Navigation| n.sessions[1].workspace_id = None,
        |n: &mut Navigation| n.sessions[1].created_at = String::new(),
    ] {
        let mut nav = navigation();
        change(&mut nav);
        assert!(capture(&nav).is_none());
    }
}
