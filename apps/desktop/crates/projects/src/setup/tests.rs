use super::*;
use serde_json::json;

fn draft(git: Option<bool>, location: Option<Location>) -> Draft {
    Draft::new(
        serde_json::from_value(json!({
            "id":"proj", "name":"docs", "createdAt":"2026-01-01",
            "locations":[{ "folderPath":"/docs", "isGitRepository":git }],
            "worktreeBase": { "remote":"origin", "branch":"trunk" },
            "defaultRunLocation":location
        }))
        .unwrap(),
    )
}

fn release() -> Base {
    Base {
        remote: "upstream".into(),
        branch: "release/v2".into(),
    }
}

#[test]
fn only_probed_repositories_can_inherit_a_worktree_preference() {
    for git in [Some(false), None] {
        let mut project = draft(git, Some(Location::NewWorktree));
        assert!(!project.selection().new_worktree);
        project.choose_location(Location::NewWorktree);
        project.pick_base(release());
        project.remember = true;
        assert!(!project.selection().new_worktree);
        assert!(project.changes().is_none());
    }
    let project = draft(Some(true), Some(Location::NewWorktree));
    assert!(project.selection().new_worktree);
    assert!(project.changes().is_none());
}

#[test]
fn selecting_a_directory_discards_any_pending_worktree_edits() {
    let mut project = draft(Some(true), None);
    assert!(!project.selection().new_worktree);
    project.choose_location(Location::NewWorktree);
    assert!(project.selection().new_worktree);
    assert!(project.changes().is_none());
    project.pick_base(release());
    assert_eq!(
        serde_json::to_value(project.changes().unwrap()).unwrap(),
        json!({"worktreeBase":{"remote":"upstream","branch":"release/v2"}})
    );

    project.choose_location(Location::ProjectDirectory);
    assert_eq!(
        project.selection(),
        Selection {
            id: "proj".into(),
            name: "docs".into(),
            new_worktree: false
        }
    );
    assert!(project.changes().is_none());
}

#[test]
fn reselecting_worktree_does_not_restore_abandoned_project_edits() {
    let mut project = draft(Some(true), None);
    project.choose_location(Location::NewWorktree);
    project.pick_base(release());
    project.remember = true;
    project.choose_location(Location::ProjectDirectory);
    project.choose_location(Location::NewWorktree);
    assert_eq!(project.base_label(), "origin/trunk");
    assert!(project.changes().is_none());
}

#[test]
fn remembering_a_location_never_resets_the_base_branch() {
    let mut project = draft(Some(true), Some(Location::NewWorktree));
    project.choose_location(Location::ProjectDirectory);
    assert!(project.changes().is_none());
    project.remember = true;
    assert_eq!(
        serde_json::to_value(project.changes().unwrap()).unwrap(),
        json!({"defaultRunLocation":"projectDirectory"})
    );
}

#[test]
fn explicitly_remembering_the_directory_overrides_a_local_worktree_choice() {
    let mut project = draft(Some(true), None);
    project.remember = true;
    assert_eq!(
        serde_json::to_value(project.changes()).unwrap(),
        json!({"defaultRunLocation":"projectDirectory"})
    );
}

#[test]
fn the_legacy_base_is_only_saved_when_explicitly_selected() {
    let mut project = draft(Some(true), Some(Location::NewWorktree));
    project.project.worktree_base = None;
    assert_eq!(project.base_label(), "origin/main");
    assert!(project.changes().is_none());
    project.pick_base(Base {
        remote: "origin".into(),
        branch: "main".into(),
    });
    assert_eq!(
        json!(project.changes().unwrap()),
        json!({"worktreeBase":{"remote":"origin","branch":"main"}})
    );
}

fn checkout(id: &str, server: &str, repo: &str, git: bool) -> Project {
    serde_json::from_value(json!({
        "id": id, "name": id, "createdAt": "2026-02-01", "repoKey": repo,
        "locations":[{"id":format!("folder-{id}"),"projectId":id,"serverId":server,
                      "folderPath":format!("D:/src/{id}"),"isGitRepository":git}]
    }))
    .unwrap()
}

#[test]
fn restored_run_choices_use_live_identity_and_git_status_but_keep_the_draft_intent() {
    let mut project = checkout("app", "windows", "org/app", true);
    project.default_run_location = Some(Location::NewWorktree);
    let selected = Selection {
        id: "APP".into(),
        name: "old name".into(),
        new_worktree: false,
    };
    let mut catalog = Catalog::default();
    assert!(Draft::for_selection(&catalog, &selected).is_err());
    catalog.adopt(&project);
    let draft = Draft::for_selection(&catalog, &selected).unwrap();
    assert_eq!(draft.selection().name, "app");
    assert_eq!(draft.selection().id, "app");
    assert_eq!(draft.location, Location::ProjectDirectory);
    assert!(draft.changes().is_none());
    catalog.adopt(&checkout("app", "windows", "org/app", false));
    assert!(Draft::for_selection(&catalog, &selected).is_err());
}

#[test]
fn confirmed_settings_update_only_different_fields_on_linked_git_checkouts() {
    let project = checkout("app", "windows", "org/app", true);
    let mut already_set = checkout("ready", "windows", "org/app", true);
    already_set.default_run_location = Some(Location::NewWorktree);
    already_set.worktree_base = Some(release());
    let mut linked = checkout("other", "windows", "org/app", true);
    linked.default_run_location = Some(Location::NewWorktree);
    let mut catalog = Catalog::default();
    for entry in [
        project.clone(),
        linked.clone(),
        already_set,
        checkout("docs", "windows", "org/docs", true),
        checkout("another", "mac", "org/app", true),
        checkout("plain", "windows", "org/app", false),
    ] {
        catalog.adopt(&entry);
    }

    let mut draft = Draft::new(project.clone());
    draft.link(&catalog);
    let branches = draft.branch_checkouts();
    assert_eq!(
        branches.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["app", "other", "ready"]
    );
    draft.choose_location(Location::NewWorktree);
    assert!(draft.next_update().is_none());
    draft.remember = true;
    draft.pick_base(release());
    let (target, patch) = draft.next_update().unwrap();
    assert_eq!(target.id, "app");
    assert_eq!(
        serde_json::to_value(&patch).unwrap(),
        json!({
            "defaultRunLocation":"newWorktree", "worktreeBase":{"remote":"upstream","branch":"release/v2"}
        })
    );
    let mut saved = project;
    saved.default_run_location = Some(Location::NewWorktree);
    saved.worktree_base = Some(release());
    let confirmed = patch.validate(target, saved).unwrap();
    draft.record(confirmed);

    let (target, patch) = draft.next_update().unwrap();
    assert_eq!(target.id, "other");
    assert_eq!(
        serde_json::to_value(&patch).unwrap(),
        json!({
            "worktreeBase":{"remote":"upstream","branch":"release/v2"}
        })
    );
    assert!(patch.validate(target, linked.clone()).is_err());
    let (retry, patch) = draft.next_update().unwrap();
    assert_eq!(retry.id, "other");
    linked.worktree_base = Some(release());
    let confirmed = patch.validate(retry, linked).unwrap();
    draft.record(confirmed);
    assert!(draft.next_update().is_none());
    assert_eq!(draft.selection().id, "app");
}

#[test]
fn a_run_location_save_checks_the_machine_path_id_and_requested_default() {
    let mut draft = Draft::new(checkout("app", "windows", "org/app", true));
    draft.remember = true;
    let (target, patch) = draft.next_update().unwrap();
    assert!(patch.validate(target, target.clone()).is_err());
    let response = |machine: &str, id: &str, path: &str| {
        serde_json::from_value(json!({
            "id": id, "name":"app", "createdAt":"2026-02-01", "repoKey":"org/app",
            "defaultRunLocation":"projectDirectory",
            "locations":[{"id":"folder-app","projectId":"app","serverId":machine,
                          "folderPath":path,"isGitRepository":true}]
        }))
        .unwrap()
    };
    let path = "D:/src/app";
    for invalid in [
        response("windows", "other", path),
        response("windows", "APP", path),
        response("linux", "app", path),
        response("windows", "app", "D:/src/elsewhere"),
    ] {
        assert!(patch.validate(target, invalid).is_err());
    }
    let saved = patch
        .validate(target, response("windows", "app", path))
        .unwrap();
    assert_eq!(saved.path(), path);
}

#[test]
fn an_explicit_choice_reconciles_a_linked_default_even_if_the_current_one_matches() {
    let mut project = checkout("app", "windows", "org/app", true);
    project.default_run_location = Some(Location::ProjectDirectory);
    let mut catalog = Catalog::default();
    catalog.adopt(&checkout("mirror", "windows", "org/app", true));
    let mut draft = Draft::new(project);
    draft.link(&catalog);
    assert!(draft.next_update().is_none());
    draft.remember = true;
    let (target, patch) = draft.next_update().unwrap();
    assert_eq!(target.id, "mirror");
    assert_eq!(
        serde_json::to_value(&patch).unwrap(),
        json!({"defaultRunLocation":"projectDirectory"})
    );
}

#[test]
fn a_shared_file_remote_can_receive_settings_without_becoming_a_clone_source() {
    let project = |machine: &str| -> Project {
        serde_json::from_value(json!({
            "id":"app", "name":"App", "createdAt":"2026-02-01",
            "repoKey":"127.0.0.1/tmp/team/app", "repoUrl":"file://127.0.0.1/tmp/team/app.git",
            "locations":[{"id":"folder","projectId":"app","serverId":machine,
                          "folderPath":format!("/{machine}/app"),"isGitRepository":true}]
        }))
        .unwrap()
    };
    let local = project("desktop");
    let remote = project("laptop");
    assert!(remote.remote().is_none());
    let mut catalog = Catalog::default();
    catalog.adopt(&local);
    let mut peer = Catalog::default();
    peer.adopt(&remote);
    catalog.include_peer("laptop", peer);

    let mut draft = Draft::for_selection(
        &catalog,
        &Selection {
            id: "app".into(),
            name: "App".into(),
            new_worktree: true,
        },
    )
    .unwrap();
    assert!(draft.changes().is_none());
    draft.remember = true;
    for machine in ["desktop", "laptop"] {
        let (target, changes) = draft.next_update().unwrap();
        assert_eq!(target.machine(), Some(machine));
        assert_eq!(json!(changes), json!({"defaultRunLocation":"newWorktree"}));
        let mut reply = project(machine);
        reply.default_run_location = Some(Location::NewWorktree);
        let saved = changes.validate(target, reply).unwrap();
        catalog.update(&saved);
        draft.record(saved);
    }
    assert!(draft.next_update().is_none());
    assert_eq!(catalog.project("app").unwrap().path(), "/desktop/app");
    assert!(
        catalog
            .for_picker()
            .iter()
            .all(|p| p.default_run_location == Some(Location::NewWorktree))
    );
}

#[test]
fn explicitly_choosing_the_current_base_aligns_peers_without_remembering_a_temporary_location() {
    let mut local = checkout("app", "mac", "org/app", true);
    local.worktree_base = Some(release());
    let mut catalog = Catalog::default();
    catalog.adopt(&local);
    for (machine, repo, git) in [
        ("linux", "org/app", true),
        ("other", "org/different", true),
        ("plain", "org/app", false),
    ] {
        let mut peer = Catalog::default();
        peer.adopt(&checkout("app", machine, repo, git));
        catalog.include_peer(machine, peer);
    }

    let mut draft = Draft::new(local);
    draft.link(&catalog);
    draft.choose_location(Location::NewWorktree);
    assert_eq!(draft.base_label(), "upstream/release/v2");
    assert!(draft.changes().is_none());
    let branches = draft.branch_checkouts();
    assert_eq!(
        branches
            .iter()
            .map(|p| (p.machine(), p.id.as_str()))
            .collect::<Vec<_>>(),
        [(Some("linux"), "app"), (Some("mac"), "app")]
    );
    draft.pick_base(release());
    assert!(draft.changes_base());
    let (target, changes) = draft.next_update().unwrap();
    assert_eq!(target.machine(), Some("linux"));
    assert_eq!(
        json!(changes),
        json!({"worktreeBase":{"remote":"upstream","branch":"release/v2"}})
    );
    let mut reply = target.clone();
    reply.worktree_base = Some(release());
    let saved = changes.validate(target, reply).unwrap();
    draft.record(saved);
    assert!(draft.next_update().is_none());
    assert!(!draft.changes_base());
    assert_eq!(draft.project.machine(), Some("mac"));
    assert!(draft.members().all(|p| p.default_run_location.is_none()));
}
