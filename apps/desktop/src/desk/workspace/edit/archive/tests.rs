use super::{Archives, Impact, Receipt};
use crate::desk::runner::tests::navigation;
use desktop_core::navigation::{Checkout, Navigation};

fn impact(nav: &Navigation) -> Impact {
    Impact::capture(&nav.workspaces[0], nav, [nav].into_iter())
}

fn message(nav: &Navigation) -> String {
    impact(nav).message("Release notes", "Build Mac", false)
}

#[test]
fn archive_warns_before_removing_a_managed_checkout_even_without_an_open_chat() {
    let mut nav = navigation();
    nav.sessions.clear();
    nav.workspaces[0].default_checkout_id = Some("main".into());
    nav.checkouts.push(Checkout {
        id: "main".into(),
        server_id: Some("dev".into()),
        ..Checkout::default()
    });
    let plain = impact(&nav);
    assert_eq!(
        message(&nav),
        "This will archive “Release notes” on Build Mac."
    );
    nav.checkouts[0].worktree_name = Some("feature".into());
    let warning = message(&nav);
    assert!(warning.contains("worktrees") && warning.contains("ignored files"));
    assert!(plain != impact(&nav));
    nav.checkouts[0].retired_at = Some("retired".into());
    assert!(plain == impact(&nav));
}

#[test]
fn archive_includes_side_chat_worktrees_and_rechecks_changes_during_confirmation() {
    let mut nav = navigation();
    nav.checkouts.push(Checkout {
        id: "side".into(),
        server_id: Some("dev".into()),
        worktree_name: Some("review".into()),
        ..Checkout::default()
    });
    let plain = impact(&nav);
    nav.sessions[1].checkout_id = Some("SIDE".into());
    assert!(message(&nav).contains("ignored files"));
    let confirmed = impact(&nav);
    nav.checkouts[0].path = "/replacement".into();
    assert!(confirmed != impact(&nav));
    nav.checkouts[0].path.clear();
    nav.checkouts[0].worktree_name = Some("other".into());
    assert!(confirmed != impact(&nav));
    nav.checkouts.clear();
    nav.sessions[1].worktree_name = Some("review".into());
    assert!(message(&nav).contains("ignored files"));
    nav.sessions[1].server_id = Some("guest".into());
    assert!(plain == impact(&nav));
    nav.sessions[1].server_id = Some("dev".into());
    nav.sessions[1].workspace_id = Some("other".into());
    assert!(plain == impact(&nav));
}

#[test]
fn archive_warns_about_attached_children_across_machines_but_not_detached_agents_or_forks() {
    let nav = navigation();
    let mut guest = Navigation::default();
    let mut child = nav.sessions[1].clone();
    child.server_id = Some("guest".into());
    child.created_by_agent_machine_id = Some("dev".into());
    child.created_by_agent_id = Some(nav.sessions[0].id.to_ascii_uppercase());
    guest.sessions.push(child);
    let capture =
        |guest: &Navigation| Impact::capture(&nav.workspaces[0], &nav, [&nav, guest].into_iter());
    let warning = capture(&guest).message("Release notes", "Build Mac", false);
    assert!(warning.contains("attached agents") && warning.contains("ignored files"));
    let before = capture(&guest);
    guest.sessions[0].created_at = "new".into();
    assert!(before != capture(&guest));
    guest.sessions[0].is_detached = true;
    assert!(capture(&guest) == impact(&nav));
    guest.sessions[0].is_detached = false;
    guest.sessions[0].created_by_agent_machine_id = Some("other".into());
    assert!(capture(&guest) == impact(&nav));
    guest.sessions[0].created_by_agent_machine_id = None;
    guest.sessions[0].forked_from_agent_machine_id = Some("dev".into());
    guest.sessions[0].forked_from_agent_id = guest.sessions[0].created_by_agent_id.take();
    assert!(capture(&guest) == impact(&nav));
}

#[test]
fn sandbox_removal_keeps_its_own_confirmation() {
    let warning = impact(&navigation()).message("Release notes", "Build Mac", true);
    assert!(warning.contains("removes this sandbox") && warning.contains("Push your changes"));
    assert!(!warning.contains("worktrees"));
}

#[test]
fn a_rejected_archive_or_a_different_workspace_cannot_trigger_navigation() {
    let mut receipt = Receipt {
        workspace_id: "current".into(),
        archived: false,
    };
    assert!(receipt.confirm("current").is_err());
    receipt.archived = true;
    assert!(receipt.confirm("current").is_ok());
    assert!(receipt.confirm("other").is_err());
    assert!(
        serde_json::from_str::<Receipt>(r#"{"workspaceId":"current","deferred":true}"#).is_err()
    );
}

#[test]
fn overlapping_archives_are_scoped_to_the_owning_desk_and_workspace() {
    let first = Archives::default();
    let second = Archives::default();
    let lease = first.begin("workspace").unwrap();
    assert!(first.begin("different").is_ok());
    assert!(second.begin("workspace").is_ok());
    assert!(first.begin("workspace").is_err());
    drop(lease);
    assert!(first.begin("workspace").is_ok());
}
