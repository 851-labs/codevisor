use super::*;
use crate::git::{Phase, Purpose};
use serde_json::json;

const KEY: &str = "git.example/team/site";
const REMOTE: &str = "git@git.example:Team/Site.git";

fn routes() -> Routes {
    let destination = Client::new("https://destination.invalid", None).unwrap();
    let source = Client::new("https://source.invalid", None).unwrap();
    let mut routes = Routes::new(destination.clone(), Some("to".into()));
    routes.replace(vec![
        ("to".into(), "Desktop".into(), destination),
        ("from".into(), "Laptop".into(), source),
    ]);
    routes
}

fn pending() -> MissingCheckout {
    MissingCheckout {
        machine_id: "to".into(),
        source: None,
        repo_key: KEY.into(),
        name: "Old display name".into(),
        new_worktree: true,
    }
}

fn project(machine: &str, id: &str, url: &str) -> Project {
    serde_json::from_value(json!({
        "id":id, "name":"Site", "createdAt":"2026-02-01", "repoKey":KEY, "repoUrl":url,
        "worktreeBase":{"remote":"upstream","branch":"trunk"},
        "defaultRunLocation":"projectDirectory",
        "locations":[{"serverId":machine,"folderPath":format!("/src/{id}"),"isGitRepository":true}]
    }))
    .unwrap()
}

fn catalog(source: Project) -> Catalog {
    let mut peer = Catalog::default();
    peer.adopt(&source);
    let mut target = Catalog::default();
    target.include_peer("from", peer);
    target
}

fn checkout(routes: &Routes) -> Destination {
    let catalog = catalog(project("from", "source", REMOTE));
    let Checkout::Clone(destination) = Checkout::resolve(&pending(), &catalog, routes).unwrap()
    else {
        panic!("Expected clone confirmation");
    };
    destination
}

#[test]
fn a_missing_checkout_needs_an_access_check_on_the_still_connected_destination() {
    let mut routes = routes();
    let destination = checkout(&routes);
    let checked = |ok| {
        Phase::Checked(api::Check {
            access: api::Access { ok, code: None },
            status: None,
            source: None,
        })
    };
    assert!(!Phase::Editing.allows_clone(&destination));
    assert!(!Phase::SignedIn(None).allows_clone(&destination));
    assert!(!checked(false).allows_clone(&destination));
    assert!(checked(true).allows_clone(&destination));
    assert!(Phase::Editing.allows_clone(&routes.current.clone().into()));
    routes.revoke();
    assert!(!checked(true).allows_clone(&destination));
}

#[test]
fn a_fresh_local_checkout_supersedes_a_pending_clone_only_if_unambiguous() {
    let mut routes = routes();
    routes.replace(vec![(
        "to".into(),
        "Desktop".into(),
        routes.current.client.clone(),
    )]);
    let mut target = Catalog::default();
    target.adopt(&project("to", "existing", REMOTE));
    let Checkout::Existing(existing) = Checkout::resolve(&pending(), &target, &routes).unwrap()
    else {
        panic!("Expected the current destination checkout");
    };
    assert_eq!(existing.id, "existing");
    assert_eq!(existing.path(), "/src/existing");

    target.adopt(&project("to", "second", REMOTE));
    assert!(Checkout::resolve(&pending(), &target, &routes).is_err());
}

#[test]
fn a_background_clone_preserves_a_newer_project_selection() {
    use crate::{ProjectPreferences, Selection};
    let mut catalog = Catalog::default();
    catalog.adopt(&project("to", "clone", REMOTE));
    let selection = |id: &str| Selection {
        id: id.into(),
        name: id.into(),
        new_worktree: false,
    };
    let mut prefs = ProjectPreferences::default();
    let cloned = selection("clone");
    assert!(prefs.remember_checkout("to", None, &cloned, &catalog));
    assert_eq!(prefs.last_selection("to"), Some(&cloned));
    let other = selection("other");
    prefs.remember_project("to", other.clone());
    assert!(!prefs.remember_checkout("to", Some(&cloned), &cloned, &catalog));
    assert_eq!(prefs.last_selection("to"), Some(&other));
    prefs.remember_selection("to", None, &catalog);
    assert!(!prefs.remember_checkout("to", Some(&other), &cloned, &catalog));
    assert!(prefs.last_selection("to").is_none());
}

#[test]
fn checkout_uses_only_the_verified_git_remote_and_adopts_the_returned_id() {
    let routes = routes();
    let target = checkout(&routes);
    let request = api::CloneRequest::from_plan("job".into(), target.plan.as_ref().unwrap());
    assert_eq!(
        serde_json::to_value(&request).unwrap(),
        json!({
            "id":"job","name":"Site","url":REMOTE,
            "worktreeBase":{"remote":"upstream","branch":"trunk"},
            "defaultRunLocation":"projectDirectory"
        })
    );

    let adopted = target
        .accept(project(
            "to",
            "adopted",
            "https://git.example/team/site.git",
        ))
        .unwrap();
    assert_eq!(adopted.id, "adopted");
    assert_eq!(adopted.path(), "/src/adopted");
    assert!(target.accept(project("from", "foreign", REMOTE)).is_err());
    assert!(
        target
            .accept(project("to", "different", "git@git.example:team/other"))
            .is_err()
    );
}

#[test]
fn a_group_name_cannot_select_a_parent_folder_or_a_windows_device() {
    for unsafe_name in [
        "..",
        "../other",
        r"C:\other",
        "NUL",
        "lpt1.txt",
        "trailing.",
    ] {
        assert_eq!(folder_name(unsafe_name, REMOTE).unwrap(), "Site");
    }
    assert!(folder_name("..", "git@git.example:team/aux.git").is_err());
    assert_eq!(folder_name(" Team Site ", REMOTE).unwrap(), "Team Site");
}

#[test]
fn unsafe_or_mismatched_remotes_never_become_a_cross_machine_clone_request() {
    let routes = routes();
    for remote in [
        "file:///src/site",
        "https://git.example/team/site.git?ref=other",
        "https://name@git.example/team/site.git",
        "https:////name@git.example/team/site.git",
        "git@git.example://team/site.git",
        "https://git.example/team/site.git#other",
        "git@other.example:team/site.git",
        "git@git.example:team/other.git",
        "ssh://git@git.example/team/\nsite.git",
    ] {
        let catalog = catalog(project("from", "site", remote));
        assert!(
            Checkout::resolve(&pending(), &catalog, &routes).is_err(),
            "{remote:?}"
        );
    }
    let catalog = catalog(project(
        "from",
        "site",
        "ssh://git@git.example:2222/Team/SITE.git",
    ));
    assert!(matches!(
        Checkout::resolve(&pending(), &catalog, &routes),
        Ok(Checkout::Clone(_))
    ));
}

#[test]
fn moving_the_source_folder_requires_fresh_project_setup() {
    let routes = routes();
    let plan = checkout(&routes).plan.unwrap();
    let moved = serde_json::from_value(json!({
        "id":"source", "name":"Site", "createdAt":"2026-02-01", "repoKey":KEY, "repoUrl":REMOTE,
        "locations":[{"serverId":"from","folderPath":"/other/source","isGitRepository":true}]
    }))
    .unwrap();
    assert!(!plan.matches_source(&moved));
}

#[test]
fn changing_even_the_protocol_requires_a_new_source_confirmation() {
    let routes = routes();
    let target = checkout(&routes);
    let plan = target.plan.unwrap();
    assert!(plan.matches_source(&project("from", "source", REMOTE)));
    assert!(!plan.matches_source(&project("from", "replacement", REMOTE)));
    assert!(!plan.matches_source(&project("other", "source", REMOTE)));
    assert!(!plan.matches_source(&project(
        "from",
        "source",
        "https://git.example/team/site.git"
    )));
}

#[test]
fn revoking_the_source_invalidates_both_preflight_and_late_results() {
    let mut routes = routes();
    let target = checkout(&routes);
    assert!(target.checked().is_ok());
    routes.replace(vec![(
        "to".into(),
        "Desktop".into(),
        routes.current.client.clone(),
    )]);
    assert!(routes.current.checked().is_ok());
    assert!(target.checked().is_err());
    assert!(target.accept(project("to", "late", REMOTE)).is_err());
}

#[test]
fn replacing_a_checkout_at_the_same_path_invalidates_the_clone_plan() {
    let routes = routes();
    let plan = checkout(&routes).plan.unwrap();
    let mut recreated = project("from", "source", REMOTE);
    recreated.created_at = Some("2026-02-02T00:00:00Z".parse().unwrap());
    assert!(!plan.matches_source(&recreated));
    let registered_again = serde_json::from_value(json!({
        "id":"source", "name":"Site", "createdAt":"2026-02-01", "repoKey":KEY, "repoUrl":REMOTE,
        "locations":[{"id":"new","serverId":"from","folderPath":"/src/source","isGitRepository":true}]
    })).unwrap();
    assert!(!plan.matches_source(&registered_again));
}

#[test]
fn canceling_a_fork_access_check_closes_the_sheet_instead_of_editing_the_url() {
    let pending = Phase::Checking {
        _task: gpui::Task::ready(()),
    };
    assert!(!pending.cancel_returns_to_form(Purpose::Access));
    assert!(!pending.cancel_returns_to_form(Purpose::Send));
    assert!(pending.cancel_returns_to_form(Purpose::Clone));
    assert!(!Phase::Editing.cancel_returns_to_form(Purpose::Clone));
    assert!(!Phase::SignedIn(None).cancel_returns_to_form(Purpose::Access));
}
