use super::*;
use serde_json::{Value, json};

fn row() -> Value {
    json!({
        "id":"project", "name":"Desktop", "createdAt":"2026-11-01",
        "repoKey":"example.org/team/repository",
        "locations":[{"id":"root","projectId":"project","serverId":"a",
            "folderPath":"/workspace/repository","isGitRepository":true}],
        "worktreeBase":{"remote":"origin","branch":"main"},
        "defaultRunLocation":"projectDirectory"
    })
}

fn snapshot(value: Value) -> Option<Checkout> {
    Checkout::collect("a", &[serde_json::from_value(value).unwrap()]).pop()
}

fn base(branch: &str) -> DefaultChange {
    DefaultChange::WorktreeBase(Some(WorktreeBase {
        remote: "origin".into(),
        branch: branch.into(),
    }))
}

#[test]
fn an_offline_copy_is_identified_by_its_git_registration_and_not_just_its_repo_key() {
    let original = snapshot(row()).unwrap();
    for (pointer, value) in [
        ("/id", json!("other")),
        ("/createdAt", json!("new")),
        ("/locations/0/projectId", json!("other")),
        ("/locations/0/serverId", json!("A")),
        ("/locations/0/isGitRepository", json!(false)),
        ("/locations/0/id", json!("replacement")),
        ("/locations/0/folderPath", json!("/other")),
        ("/repoKey", json!("example.org/other")),
    ] {
        let mut changed = row();
        *changed.pointer_mut(pointer).unwrap() = value;
        assert!(
            !snapshot(changed).is_some_and(|current| original.matches(&current)),
            "{pointer}"
        );
    }
    for marker in ["isBot", "isScratch"] {
        let mut changed = row();
        changed[marker] = json!(true);
        assert!(snapshot(changed).is_none());
    }
    let mut other = row();
    other["id"] = json!("PROJECT");
    let projects: Vec<Project> = serde_json::from_value(json!([row(), other])).unwrap();
    assert!(Checkout::collect("a", &projects).is_empty());
}

#[test]
fn a_reconnected_checkout_applies_only_the_requested_field_and_recognizes_lost_receipts() {
    let original = snapshot(row()).unwrap();
    let mut current = row();
    current["defaultRunLocation"] = json!("newWorktree");
    let different_location = snapshot(current.clone()).unwrap();
    assert_eq!(
        original.review(&different_location, &base("next")),
        Decision::Apply
    );
    assert_eq!(
        original.review(&different_location, &base("main")),
        Decision::Done
    );
    current["worktreeBase"]["branch"] = json!("somebody-else");
    assert_eq!(
        original.review(&snapshot(current.clone()).unwrap(), &base("next")),
        Decision::Conflict
    );
    current["worktreeBase"]["branch"] = json!("next");
    assert_eq!(
        original.review(&snapshot(current).unwrap(), &base("next")),
        Decision::Done
    );
}

#[test]
fn resetting_a_base_does_not_patch_the_run_location_or_serialize_arbitrary_keys() {
    let reset = DefaultChange::WorktreeBase(None);
    assert_eq!(
        serde_json::to_value(&reset).unwrap(),
        json!({"worktreeBase":null})
    );
    assert_eq!(
        serde_json::to_value(DefaultChange::DefaultRunLocation("newWorktree".into())).unwrap(),
        json!({"defaultRunLocation":"newWorktree"})
    );
    assert!(serde_json::from_value::<DefaultChange>(json!({"name":"rename"})).is_err());
    let original = snapshot(row()).unwrap();
    assert_eq!(original.review(&original, &reset), Decision::Apply);
    assert_eq!(
        original.review(
            &original,
            &DefaultChange::DefaultRunLocation("scratch".into())
        ),
        Decision::Conflict
    );
}

#[test]
fn a_live_catalog_entry_must_still_match_the_checkout_registration_before_the_patch() {
    let original = snapshot(row()).unwrap();
    let decode = |row| serde_json::from_value::<crate::catalog::Project>(row).unwrap();
    let current = decode(row());
    assert!(original.verified("a", &current).as_ref() == Some(&original));
    assert!(original.verified("b", &current).is_none());
    for (path, value) in [
        ("/createdAt", json!("2026-12-25")),
        ("/locations/0/id", json!("other")),
        ("/locations/0/folderPath", json!("/different")),
        ("/locations/0/isGitRepository", json!(false)),
        ("/id", json!("other")),
        ("/repoKey", json!("another.example/app")),
    ] {
        let mut current = row();
        *current.pointer_mut(path).unwrap() = value;
        assert!(original.verified("a", &decode(current)).is_none(), "{path}");
    }
}
