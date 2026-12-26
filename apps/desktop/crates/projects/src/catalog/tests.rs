use super::*;

fn multi_machine() -> Project {
    serde_json::from_value(json!({
        "id":"app", "name":"App", "createdAt":"2026-01-01",
        "locations":[
            {"serverId":"mac", "folderPath":"/Users/dev/App", "isGitRepository":true},
            {"folderPath":"/legacy", "isGitRepository":true},
            {"serverId":"windows", "folderPath":r"D:\源 #1\App", "isGitRepository":false},
            {"serverId":"linux", "folderPath":"/srv/app"},
            {"serverId":"linux", "folderPath":"/srv/mirror", "isGitRepository":true}
        ]
    }))
    .unwrap()
}

#[test]
fn older_unscoped_listings_still_prefer_the_probed_location() {
    let mut project: Project = serde_json::from_value(json!({
        "id":"app","name":"App","createdAt":"2026-01-01",
        "locations":[
            {"folderPath":"/old"},
            {"folderPath":r"D:\src\App","isGitRepository":true}
        ]
    }))
    .unwrap();
    project.on_machine("windows");
    assert_eq!(project.path(), r"D:\src\App");
    assert!(project.is_git());
}

#[test]
fn a_selection_uses_the_same_first_machine_location_as_the_server() {
    let mut project = multi_machine();
    project.on_machine("windows");
    let directory = crate::ProjectDirectory::from(&project);
    assert_eq!(directory.path, r"D:\源 #1\App");
    assert!(!directory.is_git);
    let mut project = multi_machine();
    project.on_machine("linux");
    assert_eq!(project.path(), "/srv/app");
    assert!(!project.is_git());
}

#[test]
fn another_machines_checkout_cannot_restore_a_missing_project() {
    let mut project = multi_machine();
    project.on_machine("unavailable");
    assert!(project.selectable().is_err());
}

#[test]
fn a_case_alias_cannot_disambiguate_a_project_or_its_server_for_a_write() {
    let mut original = multi_machine();
    let mut alias = original.clone();
    alias.id = "APP".into();
    let mut unrelated = original.clone();
    unrelated.id = "different".into();
    let mut rows = vec![original.clone(), alias, unrelated];
    exclude_ambiguous_ids(&mut rows);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "different");

    original.on_machine("mac");
    assert!(original.selectable().is_ok());
    let mut ambiguous: Project = serde_json::from_value(json!({
        "id":"app", "name":"App", "createdAt":"2026-01-01",
        "locations":[
            {"id":"a", "projectId":"app", "serverId":"mac", "folderPath":"/app", "isGitRepository":true},
            {"id":"b", "projectId":"app", "serverId":"MAC", "folderPath":"/other", "isGitRepository":true}
        ]
    })).unwrap();
    ambiguous.on_machine("mac");
    assert!(!ambiguous.verified_checkout());
    assert!(ambiguous.selectable().is_err());
}

#[test]
fn choosing_an_existing_directory_reuses_its_project_and_preserves_the_server_path() {
    let mut project = multi_machine();
    project.on_machine("windows");
    let mut repeated = project.clone();
    repeated.id = "APP".into();
    let catalog = Catalog::ordered(vec![project, repeated], vec![]);
    assert_eq!(catalog.projects.len(), 1);
    let selected = catalog.at_path("d:/源 #1/app/").unwrap();
    assert_eq!(selected.id, "app");
    assert_eq!(selected.path(), r"D:\源 #1\App");
    assert!(catalog.at_path("/Users/dev/App").is_none());
    assert!(catalog.at_path("d:/源 #1/other").is_none());
}

#[test]
fn only_a_new_project_and_folder_count_as_a_sidebar_addition() {
    let mut catalog = Catalog::default();
    let project = multi_machine().added(Some("windows"), None).unwrap();
    assert!(catalog.adopt(&project));

    let replacement = serde_json::from_value(json!({
        "id":"replacement", "name":"Example", "createdAt":"2026-01-01",
        "locations":[{"serverId":"windows","folderPath":"d:/源 #1/./app/"}]
    }))
    .unwrap();
    assert!(!catalog.adopt(&replacement));
    assert_eq!(catalog.at_path(project.path()).unwrap().id, "replacement");

    let moved = serde_json::from_value(json!({
        "id":"APP", "name":"Example", "createdAt":"2026-01-01",
        "locations":[{"serverId":"windows","folderPath":"d:/new"}]
    }))
    .unwrap();
    assert!(!catalog.adopt(&moved));
    assert_eq!(catalog.project("app").unwrap().path(), "d:/new");
}

#[test]
fn folder_and_clone_results_must_resolve_on_the_chosen_machine() {
    let windows = Some("windows");
    assert!(
        multi_machine()
            .added(windows, Some("/Users/dev/App"))
            .is_err()
    );
    assert!(multi_machine().added(Some("other"), None).is_err());
    let chosen = multi_machine()
        .added(windows, Some("d:/源 #1/./app"))
        .unwrap();
    assert_eq!(chosen.machine(), windows);
    assert_eq!(chosen.path(), r"D:\源 #1\App");
    let cloned = multi_machine().added(Some("mac"), None).unwrap();
    assert!(cloned.is_git());
    assert_eq!(cloned.path(), "/Users/dev/App");
}

#[test]
fn imported_projects_require_their_own_session_but_local_projects_do_not() {
    let mut local = multi_machine();
    local.id = "local".into();
    let mut active = multi_machine();
    active.origin = Some("imported".into());
    let mut inactive = active.clone();
    inactive.id = "inactive".into();
    let mut projects = vec![inactive, active, local];
    filter_imports(
        &mut projects,
        vec![Session {
            server_id: None,
            project_id: "APP".into(),
        }],
    );
    assert_eq!(
        projects.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["app", "local"]
    );
    filter_imports(&mut projects, Vec::new());
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].id, "local");
}

#[test]
fn projects_use_latest_workspace_creation_then_project_recency_and_hide_managed_folders() {
    let projects = serde_json::from_value(json!([
        { "id": "scratch", "name":"s", "isScratch":true, "createdAt":"2026-11-01", "locations":[{"folderPath":"/s"}] },
        { "id": "bot", "name":"b", "isBot":true, "createdAt":"2026-10-01", "locations":[{"folderPath":"/b"}] },
        { "id": "c", "name":"c", "createdAt":"2026-02-01", "locations":[{"folderPath":"/c"}] },
        { "id": "a", "name":"a", "createdAt":"2026-01-01", "locations":[{"folderPath":"/a"}] },
        { "id": "d", "name":"d", "createdAt":"2026-03-01", "locations":[{"folderPath":"/d"}] },
        { "id": "b", "name":"b", "createdAt":"2026-04-01", "locations":[{"folderPath":"/b2"}] }
    ])).unwrap();
    let workspaces = serde_json::from_value(json!([
        { "projectId":"A", "createdAt":"2026-07-01", "updatedAt":"2026-07-02" },
        { "projectId":"b", "createdAt":"2026-05-01", "updatedAt":"2026-09-02" },
        { "projectId":"a", "createdAt":"2026-02-01", "updatedAt":"2026-03-01" }
    ]))
    .unwrap();
    let catalog = Catalog::ordered(projects, workspaces);
    assert_eq!(
        catalog
            .projects
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        ["a", "b", "d", "c"]
    );
}

#[test]
fn peer_workspace_recency_is_scoped_to_its_own_project_and_only_git_groups_are_shared() {
    let mut local = Catalog::ordered(
        serde_json::from_value(json!([
            {"id":"same", "name":"Local", "createdAt":"2026-03-01",
             "locations":[{"serverId":"mac", "folderPath":"/local"}]},
            {"id":"other", "name":"Other", "createdAt":"2026-01-01",
             "locations":[{"serverId":"mac", "folderPath":"/other"}]}
        ]))
        .unwrap(),
        serde_json::from_value(json!([
            {"projectId":"other","createdAt":"2026-04-01"}
        ]))
        .unwrap(),
    );
    let peer = Catalog::ordered(serde_json::from_value(json!([
        {"id":"SAME", "name":"Remote", "createdAt":"2025-01-01", "repoKey":"git/org/app",
         "locations":[{"serverId":"linux", "folderPath":"/app", "isGitRepository":true}]},
        {"id":"plain", "name":"Plain", "createdAt":"2026-02-01",
         "locations":[{"serverId":"linux", "folderPath":"/plain", "isGitRepository":false}]},
        {"id":"solo", "name":"Solo", "createdAt":"2026-01-01",
         "locations":[{"serverId":"linux", "folderPath":"/solo", "isGitRepository":true}]},
        {"id":"foreign", "name":"Foreign", "createdAt":"2026-01-01", "repoKey":"git/org/foreign",
         "locations":[{"serverId":"other", "folderPath":"/foreign", "isGitRepository":true}]}
    ])).unwrap(), serde_json::from_value(json!([
        {"projectId":"same","createdAt":"2026-05-01"}
    ])).unwrap());
    local.include_peer("linux", peer);
    let order: Vec<_> = local
        .for_picker()
        .into_iter()
        .map(|p| p.name.as_str())
        .collect();
    assert_eq!(order, ["Remote", "Other", "Local"]);
    let mut suggestions = vec![Recent {
        name: "App".into(),
        path: "/app".into(),
    }];
    local.suggestions(&mut suggestions);
    assert_eq!(suggestions.len(), 1);
}

#[test]
fn recent_folders_exclude_registered_paths_and_duplicates_on_the_server_platform() {
    let projects = serde_json::from_value(json!([
        { "id": "p", "name":"site", "createdAt":"2026-01-01", "locations":[
            {"folderPath":r"C:\src\site"}, {"folderPath":"/src/Site"}
        ] }
    ]))
    .unwrap();
    let catalog = Catalog::ordered(projects, vec![]);
    let mut recent: Vec<_> = [
        "c:/src/Site/",
        r"C:\src\old\..\Site",
        "/src/Site/",
        "/src/./Site",
        "/src/site",
        "/src/site/",
        "/other",
        r"\\FileHost\Shared\Docs",
        "//filehost/shared/docs/",
        r"\\?\C:\src\SITE",
        "relative",
        "D:relative",
        " ",
        "https://example.com/x",
    ]
    .into_iter()
    .map(|path| Recent {
        path: path.into(),
        name: "site".into(),
    })
    .collect();
    catalog.suggestions(&mut recent);
    assert_eq!(
        recent.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(),
        ["/src/site", "/other", r"\\FileHost\Shared\Docs"]
    );
}

#[test]
fn a_future_run_location_leaves_the_project_available_for_directory_sends() {
    let projects = serde_json::from_value(json!([{
        "id": "p", "name": "site", "createdAt": "2026-01-01",
        "locations": [{"folderPath": "/src/Site", "isGitRepository": true}],
        "defaultRunLocation": "futureLocation"
    }]))
    .unwrap();
    let catalog = Catalog::ordered(projects, vec![]);
    assert_eq!(catalog.projects[0].default_run_location, None);
}

#[test]
fn workspace_dates_compare_instants_even_with_different_offsets_and_fractional_precision() {
    let projects = serde_json::from_value(json!([
        {"id":"a","name":"a","createdAt":"2026-01-01","locations":[{"folderPath":"/a"}]},
        {"id":"b","name":"b","createdAt":"2026-02-01","locations":[{"folderPath":"/b"}]},
        {"id":"c","name":"c","createdAt":"2026-03-01","locations":[{"folderPath":"/c"}]}
    ]))
    .unwrap();
    let workspaces = serde_json::from_value(json!([
        {"projectId":"a","createdAt":"2026-04-02T01:00:00+02:00"},
        {"projectId":"b","createdAt":"2026-04-01T23:00:00.001Z"},
        {"projectId":"c","createdAt":"2026-04-01T23:00:00Z"}
    ]))
    .unwrap();
    let catalog = Catalog::ordered(projects, workspaces);
    assert_eq!(
        catalog.projects.iter().map(|p| &*p.id).collect::<Vec<_>>(),
        ["b", "c", "a"]
    );
}

#[test]
fn only_projects_with_a_real_machine_directory_can_be_selected() {
    let projects = serde_json::from_value(json!([
        {"id":"missing","name":"missing","createdAt":"2026-01-01","locations":[]},
        {"id":"url","name":"url","createdAt":"2026-01-01","locations":[{"folderPath":"file:///app"}]},
        {"id":"relative","name":"relative","createdAt":"2026-01-01","locations":[{"folderPath":"src/app"}]},
        {"id":"valid","name":"valid","createdAt":"2026-01-01","locations":[{"folderPath":r"D:\資料\App 2"}]}
    ])).unwrap();
    let catalog = Catalog::ordered(projects, vec![]);
    assert_eq!(
        catalog
            .projects
            .iter()
            .map(|p| p.path())
            .collect::<Vec<_>>(),
        [r"D:\資料\App 2"]
    );
}

#[test]
fn an_explicit_add_cannot_supply_an_unowned_checkout_to_the_composer() {
    for location in [
        json!({"folderPath":"/new"}),
        json!({"serverId":"home","projectId":"different","folderPath":"/new"}),
    ] {
        let project: Project = serde_json::from_value(json!({
            "id":"new", "name":"New", "createdAt":"2026-01-01",
            "locations":[location]
        }))
        .unwrap();
        assert!(project.added(Some("home"), Some("/new")).is_err());
    }
    assert!(
        multi_machine()
            .added(Some("linux"), Some("/srv/app"))
            .is_err()
    );
}

#[test]
fn folder_lookup_errors_preserve_the_status_but_hide_raw_transport_details() {
    for (status, hint) in [(403, "access"), (503, "Try again")] {
        let err = desktop_core::ServerError {
            status: reqwest::StatusCode::from_u16(status).unwrap(),
            message: "internal response details".into(),
        };
        let error = crate::ProjectDirectory::lookup_error(err.into());
        assert!(error.to_string().contains(hint));
        assert!(!error.to_string().contains("internal"));
        assert_eq!(
            error
                .downcast_ref::<desktop_core::ServerError>()
                .unwrap()
                .status
                .as_u16(),
            status
        );
    }
}
