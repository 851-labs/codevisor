use super::*;
use crate::desk::sidebar::tabs::ProjectNames;

#[test]
fn linked_subtitles_use_the_primary_checkout_even_when_it_has_no_workspaces() {
    let (mut nav, state, _, _) = fixture(3);
    let (mut peer, ..) = fixture(0);
    let checkout = &mut nav.projects[0];
    checkout.name = "Local copy".into();
    checkout.repo_key = Some("org/app".into());
    checkout.created_at = "2026-01-01".into();
    let scratch = &mut nav.projects[1];
    scratch.name = "Scratch".into();
    scratch.is_scratch = true;
    scratch.repo_key = Some("org/app".into());
    nav.workspaces[2].project_id = "missing".into();

    let primary = &mut peer.projects[1];
    primary.name = "App".into();
    primary.repo_key = Some("org/app".into());
    primary.created_at = "2025-01-01".into();
    peer.projects[0].id = "missing".into();

    let projects = ProjectNames::new([("host", &nav), ("peer", &peer)]);
    let label = |ws: &Workspace| subtitle(&state, ws, &Id::List, || projects.name(ws), None);
    assert_eq!(label(&nav.workspaces[0]), "App · handle-0");
    assert_eq!(label(&nav.workspaces[1]), "Scratch · handle-1");
    assert_eq!(label(&nav.workspaces[2]), "handle-2");
}

#[test]
fn equally_old_checkouts_use_server_then_project_id_to_choose_the_name() {
    let (mut nav, ..) = fixture(1);
    let (mut peer, ..) = fixture(0);
    nav.projects[0].repo_key = Some("org/app".into());
    for project in &mut peer.projects[..2] {
        project.repo_key = Some("org/app".into());
    }
    peer.projects[0].name = "Primary".into();
    peer.projects.swap(0, 1);

    let projects = ProjectNames::new([("host", &nav), ("alpha", &peer)]);
    assert_eq!(projects.name(&nav.workspaces[0]), Some("Primary"));
}

#[test]
fn project_grouping_shows_projects_only_for_pinned_and_archived_workspaces() {
    let (mut nav, mut state, _, _) = fixture(2);
    nav.workspaces[1].is_archived = true;
    state.grouping = Grouping::Project;
    let projects = ProjectNames::new([("host", &nav)]);
    let label =
        |ws: &Workspace, group: &Id| subtitle(&state, ws, group, || projects.name(ws), None);
    let active = &nav.workspaces[0];
    assert_eq!(
        label(active, &Id::Project("project|host|p".into())),
        "handle-0"
    );
    assert_eq!(label(active, &Id::Custom(SECTION)), "handle-0");
    assert_eq!(label(active, &Id::List), "handle-0");
    assert_eq!(label(active, &Id::Pinned), "p · handle-0");
    assert_eq!(label(&nav.workspaces[1], &Id::Archive), "q · handle-1");
}

#[test]
fn status_is_separate_from_duplicate_project_branch_and_handle_text() {
    let (mut nav, mut state, _, _) = fixture(1);
    let ws = &mut nav.workspaces[0];
    ws.handle = "Working".into();
    state.grouping = Grouping::Machine;
    state.row_details.insert(RowDetail::Branch);
    let group = Id::Machine("host".into());
    let label =
        |project: &str, branch: &str| subtitle(&state, ws, &group, || Some(project), Some(branch));
    assert_eq!(
        row_status(&state, Some(Status::Working(None))),
        Some(Status::Working(None))
    );
    assert_eq!(label("Working", "Working"), "Working");
    assert_eq!(label("App", "Working"), "App · Working");
    assert_eq!(label("App", "main"), "App · main · Working");
    assert_eq!(label("", ""), "Working");
}

#[test]
fn subtitle_omits_project_heading_duplicate_branch_and_handle_matching_title() {
    let (mut nav, mut state, _, _) = fixture(1);
    let ws = &mut nav.workspaces[0];
    let project = || Some("My project");
    state.row_details.insert(RowDetail::Branch);
    assert_eq!(
        subtitle(&state, ws, &Id::List, project, Some("handle-0")),
        "My project · handle-0"
    );
    state.grouping = Grouping::Project;
    let group = Id::Project("project|host|p".into());
    assert_eq!(
        subtitle(&state, ws, &group, project, Some("handle-0")),
        "handle-0"
    );
    ws.name = ws.handle.clone();
    assert_eq!(
        subtitle(&state, ws, &group, project, Some("feature")),
        "feature"
    );
    state.row_details.remove(&RowDetail::Branch);
    assert!(subtitle(&state, ws, &group, project, Some("feature")).is_empty());
}
