use super::*;
use crate::routes::Routes;
use desktop_core::Client;
use serde_json::{Value, json};

const URL: &str = "https://example.test/team/repository.git";

fn project(published: bool) -> Value {
    json!({
        "id":"project","name":"Site","createdAt":"2026-01-02",
        "repoKey":published.then_some("example.test/team/repository"),
        "repoUrl":published.then_some(URL),
        "locations":[{"id":"site","projectId":"project","serverId":"from","folderPath":"/checkout","isGitRepository":published}]
    })
}

fn plan() -> (Routes, Publish) {
    let source = Client::new("https://source.invalid", None).unwrap();
    let target = Client::new("https://destination.invalid", None).unwrap();
    let mut routes = Routes::new(target.clone(), Some("to".into()));
    routes.replace(vec![
        ("to".into(), "Desktop".into(), target),
        ("from".into(), "Laptop".into(), source),
    ]);
    let plan = Publish::new(
        routes.peers()[0].clone(),
        routes.current.clone(),
        serde_json::from_value(project(false)).unwrap(),
    );
    (routes, plan)
}

fn review() -> Review {
    Review {
        url: URL.into(),
        initialize: true,
    }
}

#[test]
fn a_changed_commit_requirement_invalidates_both_kinds_of_approval() {
    for initialize in [true, false] {
        let approval = Review {
            initialize,
            ..review()
        };
        assert!(approval.verify(initialize).is_ok());
        assert!(approval.verify(!initialize).is_err());
        assert_eq!(
            serde_json::to_value(&approval).unwrap(),
            json!({"url":URL,"initialize":initialize})
        );
    }
}

#[test]
fn a_changed_source_or_existing_unusable_remote_cannot_be_published() {
    let (_routes, plan) = plan();
    assert!(plan.matches(&serde_json::from_value(project(false)).unwrap()));
    for (field, value) in [
        ("repoUrl", json!("file:///tmp/existing")),
        (
            "repoUrl",
            json!("https://token@example.test/team/repository"),
        ),
        ("repoKey", json!("example.test/team/repository")),
        ("name", json!("Renamed")),
        ("isBot", json!(true)),
        ("isScratch", json!(true)),
        ("createdAt", json!("2026-04-01")),
    ] {
        let mut changed = project(false);
        changed[field] = value;
        let actual: Project = serde_json::from_value(changed).unwrap();
        assert!(!plan.matches(&actual));
        assert!(!format!("{actual:?}").contains("token"));
    }
}

#[test]
fn git_success_must_return_the_same_project_location_and_exact_remote() {
    let (mut routes, plan) = plan();
    let accepted = |value| plan.accept(serde_json::from_value(value).unwrap(), &review());
    let target = accepted(project(true)).unwrap();
    assert!(target.checked().is_ok());
    let clone = target.plan.as_ref().unwrap();
    assert_eq!(clone.url, URL);
    assert_eq!(clone.source_id, "project");
    assert_eq!(clone.source.server_id(), Some("from"));
    assert_eq!(target.route.server_id(), Some("to"));
    for field in ["serverId", "folderPath", "id", "projectId"] {
        let mut changed = project(true);
        changed["locations"][0][field] = json!("other");
        assert!(accepted(changed).is_err());
    }
    for url in [
        "git@example.test:team/repository",
        "https://example.test:222/team/repository.git",
    ] {
        let mut changed = project(true);
        changed["repoUrl"] = json!(url);
        assert!(accepted(changed).is_err());
    }
    assert!(accepted(project(false)).is_err());
    routes.revoke();
    assert!(accepted(project(true)).is_err());
    assert!(target.checked().is_err());
}

#[test]
fn supported_git_remotes_share_identity_but_the_push_keeps_the_original_url() {
    for url in [
        URL,
        "ssh://git@example.test:222/team/repository.git",
        "git@example.test:Team/Repository.git",
        "git://example.test:999/team/repository.git",
    ] {
        let check = Review {
            url: url.into(),
            ..review()
        };
        assert_eq!(check.repository().unwrap(), "example.test/team/repository");
        assert_eq!(serde_json::to_value(&check).unwrap()["url"], url);
    }
}

#[test]
fn rejected_pushes_only_display_recognized_error_guidance() {
    assert!(failure(Some("identity_missing")).contains("email"));
    assert!(failure(Some("push_rejected")).contains("empty repository"));
    assert_eq!(failure(Some("private stderr")), UNKNOWN);
    assert_eq!(failure(None), UNKNOWN);
}
#[test]
fn publish_preflight_does_not_treat_local_paths_or_credentials_as_git_remotes() {
    for url in [
        "file:///tmp/site",
        "https://token@host/team/site",
        "ssh://git:x@host/team/site",
        "https://host/team/site?t=123",
    ] {
        assert!(
            Review {
                url: url.into(),
                initialize: false
            }
            .repository()
            .is_err()
        );
    }
}
