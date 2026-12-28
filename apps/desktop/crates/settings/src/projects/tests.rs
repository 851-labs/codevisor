use super::*;

pub(super) fn project(machine: &str, id: &str, repo: Option<&str>) -> Value {
    json!({
        "id":id, "name":format!("Project {id}"), "origin":"codevisor",
        "createdAt":"2025-02-01T00:00:00.000Z", "repoKey":repo,
        "locations":[{
            "id":format!("folder-{id}"), "projectId":id, "serverId":machine,
            "folderPath":format!("/src/{id}"), "isGitRepository":true
        }]
    })
}

pub(super) fn active(machine: &Machine, rows: Vec<Value>) -> Vec<Checkout> {
    Checkout::active(
        machine,
        serde_json::from_value(json!(rows)).unwrap(),
        vec![],
    )
}

pub(super) fn offline(server: &str, project: &str, title: &str) -> project_defaults::Status {
    project_defaults::Status {
        offline: vec![project_defaults::OfflineCheckout {
            server: server.into(),
            project: project.into(),
            title: title.into(),
            path: format!("/private-work/{project}"),
            name: "Archive laptop".into(),
            icon: None,
        }]
        .into(),
        ..Default::default()
    }
}

#[test]
fn groups_use_repo_keys_and_pick_the_earliest_member_across_machines() {
    let routes = ProjectRoutes::default();
    let local = Machine::fixture(&routes, "local");
    let peer = Machine::fixture(&routes, "peer");
    let repo = Some("example.test/org/repo");
    let mut first = project("peer", "b", repo);
    first["createdAt"] = json!("2024-03-02T00:00:00.000Z");
    first["name"] = json!("Earlier");
    first["locations"][0]["isGitRepository"] = json!(false);
    first["worktreeBase"] = json!({"remote":"other","branch":"plain"});
    let mut git = project("local", "a", repo);
    git["worktreeBase"] = json!({"remote":"upstream","branch":"team/task"});
    let mut rows = active(&peer, vec![first, project("peer", "a", repo)]);
    rows.extend(active(&local, vec![project("local", "c", repo), git]));
    let groups = Group::by_repository(rows);

    assert_eq!(groups.len(), 1);
    let group = &groups[0];
    assert_eq!(group.primary().project.name, "Earlier");
    assert_eq!(group.current_base().name(), "upstream/team/task");
    assert_eq!(
        group.git().map(Checkout::route).collect::<Vec<_>>(),
        ["project|local|A", "project|local|C", "project|peer|A"]
    );
    assert!(group.matches_route("repo|example.test/org/repo"));
    assert!(group.matches_route("project|peer|B"));
    assert!(group.matches_route("A"));
    assert!(!group.matches_route("b"));
    assert!(group.matches_search("/src/c", None));
    assert!(group.matches_search("project a", None));
}

#[test]
fn project_names_sort_numerically_and_equal_names_keep_stable_group_order() {
    let routes = ProjectRoutes::default();
    let machine = Machine::fixture(&routes, "local");
    let rows = [("a", "Tool 10"), ("c", "Tool 2"), ("b", "tool 2")].map(|(id, name)| {
        let mut row = project("local", id, None);
        row["name"] = json!(name);
        row
    });
    let groups = Group::by_repository(active(&machine, Vec::from(rows)));
    assert_eq!(
        groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["project|local|B", "project|local|C", "project|local|A"]
    );
}

#[test]
fn bare_picker_ids_only_resolve_the_connected_checkout_even_if_ids_collide() {
    let routes = ProjectRoutes::default();
    let local = Machine::fixture(&routes, "local");
    let peer = Machine::fixture(&routes, "peer");
    let mut rows = active(&peer, vec![project("peer", "same", Some("  "))]);
    rows.extend(active(&local, vec![project("local", "Same", None)]));
    let groups = Group::by_repository(rows);
    assert_eq!(groups.len(), 2);
    let selected = groups.iter().find(|g| g.matches_route("SAME")).unwrap();
    assert_eq!(selected.id, "project|local|SAME");
    assert_eq!(selected.current_base().name(), "origin/main");
    let route = model::checkout_route("peer", "sAmE");
    assert!(!selected.matches_route(&route));
    let other = groups.iter().find(|g| g.matches_route(&route)).unwrap();
    assert!(other.matches_route("project|peer|same"));
    assert!(!other.matches_route("same"));
    assert!(!other.matches_route("project|PEER|same"));
}

#[test]
fn only_unique_owned_active_checkouts_are_actionable() {
    let routes = ProjectRoutes::default();
    let machine = Machine::fixture(&routes, "local");
    let row = |id| project("local", id, None);
    let mut valid = row("valid");
    let foreign = project("other", "valid", None)["locations"][0].clone();
    valid["locations"]
        .as_array_mut()
        .unwrap()
        .insert(0, foreign);
    let mut scratch = row("scratch");
    scratch["isScratch"] = json!(true);
    let mut bot = row("bot");
    bot["isBot"] = json!(true);
    let mut moved = row("moved");
    moved["locations"][0]["projectId"] = json!("unrelated");
    let mut multiple = row("multiple");
    multiple["locations"]
        .as_array_mut()
        .unwrap()
        .push(row("multiple")["locations"][0].clone());
    let mut imported = row("import");
    imported["origin"] = json!("imported");
    let mut unused = row("unused");
    unused["origin"] = json!("imported");
    let rows = json!([
        valid,
        scratch,
        bot,
        moved,
        multiple,
        imported,
        unused,
        row("duplicate"),
        row("DUPLICATE"),
        row(".."),
        project("other", "foreign", None)
    ]);
    let sessions = json!([{"projectId":"IMPORT"}]);
    let projects = Checkout::active(
        &machine,
        serde_json::from_value(rows).unwrap(),
        serde_json::from_value(sessions).unwrap(),
    );
    assert_eq!(
        projects.iter().map(Checkout::route).collect::<Vec<_>>(),
        ["project|local|VALID", "project|local|IMPORT"]
    );
}

#[test]
fn stale_checkout_cannot_be_retargeted_by_machine_project_or_location_changes() {
    let routes = ProjectRoutes::default();
    let machine = Machine::fixture(&routes, "local");
    let peer = Machine::fixture(&routes, "peer");
    let original = project("local", "a", Some("org/repo"));
    let saved = active(&machine, vec![original.clone()]).pop().unwrap();
    assert!(saved.unchanged(&active(&machine, vec![original.clone()])));
    assert!(!saved.unchanged(&active(&peer, vec![project("peer", "a", Some("org/repo"))])));
    for field in [
        "/name",
        "/createdAt",
        "/repoKey",
        "/locations/0/id",
        "/locations/0/folderPath",
    ] {
        let mut changed = original.clone();
        *changed.pointer_mut(field).unwrap() = json!("changed");
        assert!(
            !saved.unchanged(&active(&machine, vec![changed])),
            "{field}"
        );
    }
}

#[test]
fn a_patch_response_must_still_identify_the_selected_checkout() {
    let routes = ProjectRoutes::default();
    let peer = Machine::fixture(&routes, "peer");
    let row = project("peer", "app", Some("org/app"));
    let checkout = active(&peer, vec![row.clone()]).pop().unwrap();
    let verify = |value| checkout.verified_update(serde_json::from_value(value).unwrap());
    let mut renamed = row;
    renamed["name"] = json!("Renamed");
    assert_eq!(verify(renamed.clone()).unwrap().project.name, "Renamed");
    for field in [
        "/id",
        "/createdAt",
        "/repoKey",
        "/locations/0/serverId",
        "/locations/0/folderPath",
    ] {
        let mut changed = renamed.clone();
        *changed.pointer_mut(field).unwrap() = json!("changed");
        assert!(verify(changed).is_err(), "{field}");
    }
}

#[test]
fn repository_display_omits_secrets() {
    assert_eq!(
        public_repo("https://user:pass@host/owner/repo?token=secret#frag"),
        "https://host/owner/repo"
    );
    assert_eq!(
        public_repo("git@host:org/repo.git?token=user@private"),
        "host:org/repo.git"
    );
}

#[test]
fn machine_labels_show_only_conflicting_defaults_in_a_shared_repository() {
    let routes = ProjectRoutes::default();
    let repo = Some("example.test/desktop");
    let mut group = active(
        &Machine::fixture(&routes, "local"),
        vec![project("local", "app", repo)],
    );
    let mut remote = project("peer", "peer-app", repo);
    remote["worktreeBase"] = json!({"remote":"origin","branch":"release/candidate"});
    remote["defaultRunLocation"] = json!("newWorktree");
    group.extend(active(&Machine::fixture(&routes, "peer"), vec![remote]));
    let mut group = Group::by_repository(group).remove(0);
    let labels = |group: &Group| {
        group
            .members
            .iter()
            .map(|row| row.different_defaults(group.differences()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        labels(&group),
        [
            Some("origin/main (default) · Project directory".into()),
            Some("origin/release/candidate · New worktree".into())
        ]
    );
    group.members[0].project.default_run_location = Some("newWorktree".into());
    assert_eq!(
        labels(&group),
        [
            Some("origin/main (default)".into()),
            Some("origin/release/candidate".into())
        ]
    );
    group.members[1].project.worktree_base = None;
    assert_eq!(labels(&group), [None, None]);
}

#[test]
fn disconnected_locations_are_searchable_but_never_become_live_members() {
    use desktop_ui::project_defaults::{OfflineCheckout, Status};

    let routes = ProjectRoutes::default();
    let online = Machine::fixture(&routes, "local");
    let repo = Some("example.test/owner/app");
    let mut rows = active(&online, vec![project("local", "a", repo)]);
    let mut group = Group::by_repository(rows.clone()).pop().unwrap();
    let copy = |server: &str, path: &str| OfflineCheckout {
        server: server.into(),
        title: "Alternate title".into(),
        project: "a".into(),
        path: path.into(),
        name: "Lab workstation".into(),
        icon: None,
    };
    let state = Status {
        offline: vec![copy("remote", "/Library/Other"), copy("LOCAL", "/stale")].into(),
        ..Status::default()
    };
    let status = Some(&state);
    assert_eq!(group.offline_locations(status).count(), 1);
    assert_eq!(group.git().count(), 1);
    assert!(group.matches_search("workstation", status));
    assert!(group.matches_search("alternate title", status));
    assert!(group.matches_search("/library/other", status));
    assert!(!group.matches_search("/stale", status));
    assert!(!group.matches_search("workstation", None));
    rows.extend(active(
        &Machine::fixture(&routes, "remote"),
        vec![project("remote", "a", repo)],
    ));
    group = Group::by_repository(rows).pop().unwrap();
    assert_eq!(group.offline_locations(status).count(), 0);
    assert!(!group.matches_search("workstation", status));
    assert_eq!(group.git().count(), 2);
}

#[test]
fn projects_with_only_offline_copies_are_read_only_and_follow_the_verified_catalog() {
    use super::listing::{Entry, Offline};
    use desktop_ui::project_defaults::{Catalog, Status};

    let routes = ProjectRoutes::default();
    let local = Machine::fixture(&routes, "local");
    let repo = "example.test/owner/repo";
    let connected = Group::by_repository(active(&local, vec![project("local", "2", Some(repo))]));
    let catalog = Catalog::from([
        (
            "repo|example.test/owner/repo".into(),
            offline("peer", "linked", "Duplicate"),
        ),
        (
            "repo|other.test/team/work".into(),
            offline("peer", "remote", "Project 11"),
        ),
        (
            "project|peer|NOTES".into(),
            offline("peer", "notes", "Project 1"),
        ),
        (
            "project|local|2".into(),
            offline("local", "2", "Stale local folder"),
        ),
        ("repo|empty".into(), Status::default()),
    ]);
    let rows = Entry::list(&connected, Some(&catalog));
    assert_eq!(
        rows.iter().map(Entry::title).collect::<Vec<_>>(),
        ["Project 1", "Project 2", "Project 11"]
    );
    assert!(matches!(
        rows.as_slice(),
        [Entry::Offline(_), Entry::Live(_), Entry::Offline(_)]
    ));
    assert_eq!(Entry::list(&connected, None).len(), 1);
    let repo = Offline::resolve("repo|other.test/team/work", Some(&catalog)).unwrap();
    assert!(repo.matches("archive laptop"));
    assert!(repo.matches("private-work/remote"));
    assert!(repo.matches("other.test/team"));
    assert!(repo.matches("project 11"));
    assert!(!repo.matches("notes"));
    assert_eq!(
        Offline::resolve("project|peer|REMOTE", Some(&catalog))
            .unwrap()
            .id,
        repo.id
    );
    assert!(Offline::resolve("project|PEER|remote", Some(&catalog)).is_none());
    assert!(Offline::resolve("remote", Some(&catalog)).is_none());
    assert!(Offline::resolve("project|peer|NOTES", None).is_none());
    assert!(Offline::resolve("repo|empty", Some(&catalog)).is_none());
}
