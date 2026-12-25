use super::{Project, missing};
use crate::projects::tests::project;

fn selection<'a>(sources: &'a [Project], targets: &[Project]) -> Vec<&'a str> {
    missing(sources, targets)
        .into_iter()
        .map(|p| p.id.as_str())
        .collect()
}

#[test]
fn preflight_only_visits_repositories_missing_from_the_target() {
    let sources = [project("mac", "a", "one"), project("mac", "b", "two")];
    let targets = [
        project("linux", "other", "one"),
        project("linux", "b", "unrelated"),
    ];
    assert_eq!(selection(&sources, &targets), ["b"]);
    assert!(selection(&[], &targets).is_empty());
    assert_eq!(selection(&sources, &[]), ["a", "b"]);
}

#[test]
fn aliases_share_one_access_check_in_bot_order() {
    let sources = [
        project("mac", "b", "two"),
        project("mac", "a", "one"),
        project("mac", "c", "two"),
    ];
    assert_eq!(selection(&sources, &[]), ["b", "a"]);
}

#[test]
fn a_missing_folder_or_unsafe_remote_cannot_exempt_a_checkout() {
    let sources = [project("mac", "a", "one")];
    let mut target = project("linux", "other", "one");
    target.locations[0].is_git_repository = false;
    assert_eq!(selection(&sources, &[target]), ["a"]);
    let mut target = project("linux", "other", "one");
    target.repo_url = None;
    assert_eq!(selection(&sources, &[target]), ["a"]);
}

#[test]
fn only_the_verified_bot_checkout_can_supply_a_remote() {
    let bot = serde_json::from_value(serde_json::json!({
        "id":"bot", "name":"Bot", "sessionId":"chat", "workspaceId":"workspace",
        "harnessId":"agent", "createdAt":"2026-01-01",
        "projects":[{"projectId":"ATTACHED", "folderName":"attached"}]
    }))
    .unwrap();
    let original = project("home", "attached", "one");
    let unrelated = project("home", "other", "one");
    assert!(super::select(&bot, &[unrelated]).is_err());
    assert!(super::select(&bot, &[original.clone(), original.clone()]).is_err());
    assert_eq!(
        super::select(&bot, std::slice::from_ref(&original))
            .unwrap()
            .len(),
        1
    );
    let mut unpublished = original;
    unpublished.repo_url = None;
    assert!(super::select(&bot, &[unpublished]).is_err());
}
