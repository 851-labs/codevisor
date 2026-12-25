use super::super::{Project, tests::project};

fn destination() -> Project {
    let mut target = project("home", "new-id", "widget");
    target.locations[0].id = "folder".into();
    target.created_at = "2026-01-01T00:00:00.000Z".into();
    target
}

#[test]
fn a_confirmed_clone_is_located_by_destination_id_and_folder() {
    let cloned = destination();
    let receipt = cloned.checkout().unwrap();
    let unrelated = project("home", "another", "widget");
    let result = Project::cloned_project(vec![unrelated, cloned.clone()], &receipt).unwrap();
    assert_eq!(result.id, cloned.id);
    assert!(Project::cloned_project(vec![], &receipt).is_err());
    assert!(Project::cloned_project(vec![cloned.clone(), cloned], &receipt).is_err());
}

#[test]
fn a_clone_receipt_cannot_select_another_registration_or_checkout() {
    let receipt = destination().checkout().unwrap();
    let mut other = destination();
    other.locations[0].server_id = "peer".into();
    assert!(Project::cloned_project(vec![other], &receipt).is_err());
    let mut replaced = destination();
    replaced.locations[0].id = "different".into();
    assert!(Project::cloned_project(vec![replaced], &receipt).is_err());
    let mut moved = destination();
    moved.locations[0].folder_path = "/src/elsewhere".into();
    assert!(Project::cloned_project(vec![moved], &receipt).is_err());
    let mut repointed = destination();
    repointed.repo_url = None;
    assert!(Project::cloned_project(vec![repointed], &receipt).is_err());
}

#[test]
fn unusable_urls_are_redacted_without_turning_into_unpublished_repositories() {
    let project: Project = serde_json::from_value(serde_json::json!({
        "id":"app","name":"Demo","createdAt":"2026-01-01","origin":"codevisor",
        "repoUrl":"https://account:private-value@example.org/demo",
        "locations":[{"serverId":"home","projectId":"app","folderPath":"/app","isGitRepository":true}]
    })).unwrap();
    assert!(!format!("{project:?}").contains("private-value"));
    assert!(project.setup_label().is_none());
}
