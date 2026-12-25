use super::*;
use serde_json::json;

#[test]
fn prioritizes_recent_git_workspaces_and_excludes_unusable_sources() {
    let mut projects = vec![];
    for id in [
        "scratch",
        "bot",
        "untracked",
        "old",
        "recent",
        "unused",
        "imported",
    ] {
        let origin = if matches!(id, "unused" | "imported") {
            "imported"
        } else {
            "codevisor"
        };
        projects.push(
            serde_json::from_value(json!({
                "id": id, "name": id, "origin": origin, "createdAt": "2026-01-01",
                "locations": [{"folderPath": id, "isGitRepository": id != "untracked"}],
                "isScratch": id == "scratch", "isBot": id == "bot"
            }))
            .unwrap(),
        );
    }
    let activity: Activity = serde_json::from_value(json!({
        "sessions": [{"projectId": "IMPORTED"}],
        "workspaces": [
            {"projectId": "recent", "createdAt": "2026-05-10"},
            {"projectId": "old", "createdAt": "2026-03-10"}
        ]
    }))
    .unwrap();
    assert_eq!(
        activity
            .order(projects)
            .into_iter()
            .filter(Project::eligible)
            .map(|p| p.id)
            .collect::<Vec<_>>(),
        ["recent", "old", "imported"]
    );
}

pub(super) fn project(machine: &str, id: &str, repo: &str) -> Project {
    serde_json::from_value(json!({
        "id":id, "name":id, "origin":"codevisor", "createdAt":"2026-01-01",
        "repoKey": format!("git.example/team/{repo}"),
        "repoUrl": format!("git@git.example:team/{repo}.git"),
        "locations":[{"serverId":machine, "projectId":id, "folderPath":format!("/src/{id}"), "isGitRepository":true}]
    })).unwrap()
}

#[test]
fn add_choices_group_by_repository_prefer_local_members_and_rank_by_fleet_activity() {
    let bot: Bot = serde_json::from_value(json!({
        "id":"bot", "name":"Bot", "sessionId":"chat", "workspaceId":"workspace",
        "harnessId":"agent", "createdAt":"2026-01-01",
        "projects":[{"projectId":"ATTACHED", "folderName":"attached"}]
    }))
    .unwrap();
    let mut local = vec![
        project("home", "attached", "one"),
        project("home", "local", "two"),
        project("home", "nongit", "files"),
    ];
    local[2].locations[0].is_git_repository = false;
    let mut first = vec![
        project("first", "duplicate", "one"),
        project("first", "peer", "two"),
        project("first", "attached", "three"),
        project("first", "files", "files"),
        project("first", "solo", "unpublished"),
    ];
    first[1].last_workspace = "2026-02-01".into();
    first[4].repo_key = None;
    first[4].repo_url = None;
    let mut second = vec![project("second", "attached", "three")];
    second[0].last_workspace = "2026-03-01".into();

    let choices = choices(
        &bot,
        &local,
        [("first", first.as_slice()), ("second", second.as_slice())],
    );
    let actual: Vec<_> = choices
        .iter()
        .map(|choice| (choice.source.as_deref(), choice.project.id.as_str()))
        .collect();
    assert_eq!(
        actual,
        [
            (Some("second"), "attached"),
            (None, "local"),
            (Some("first"), "solo"),
        ]
    );
    assert!(choices[2].project.remote().is_none());
}

#[test]
fn only_the_first_location_on_the_selected_machine_can_supply_a_bot_checkout() {
    let mut mixed = project("other", "repo", "repo");
    let mut home = project("home", "repo", "repo");
    home.locations[0].is_git_repository = false;
    mixed.locations.extend(home.locations);
    mixed
        .locations
        .extend(project("home", "repo", "repo").locations);
    let scoped = mixed.clone().on_machine("home").unwrap();
    assert!(!scoped.eligible());
    assert!(mixed.clone().registered("unknown", None).is_err());
    assert!(
        mixed
            .clone()
            .registered("other", Some("/src/wrong"))
            .is_err()
    );
    assert!(mixed.clone().registered("other", Some("/src/repo")).is_ok());
    mixed.locations[0].project_id = "different".into();
    assert!(mixed.registered("other", None).is_err());
}

#[test]
fn review_cannot_authorize_a_replaced_or_ambiguous_folder() {
    let original = project("home", "widget", "widget");
    let list = [original.clone()];
    assert!(original.require_current(&list).is_ok());
    assert!(original.require_current(&[]).is_err());
    assert!(
        original
            .require_current(&[original.clone(), original.clone()])
            .is_err()
    );
    let elsewhere = project("peer", "widget", "widget");
    assert!(original.require_current(&[elsewhere]).is_err());
    let different = project("home", "widget", "other");
    assert!(original.require_current(&[different]).is_err());
    let mut moved = original.clone();
    moved.locations[0].folder_path = "/elsewhere".into();
    assert!(original.require_current(&[moved]).is_err());
}

#[test]
fn only_matching_published_remotes_can_be_forwarded_to_another_machine() {
    let mut source = project("peer", "widget", "widget");
    for (url, valid) in [
        ("https://git.example/Team/Widget.git", true),
        ("git@git.example:team/widget.git", true),
        ("ssh://git@git.example:2222/team/widget", true),
        ("https://git.example/team/other", false),
        ("https://user@git.example/team/widget.git", false),
        ("https://git.example/team/widget.git?private=example", false),
        ("https:git.example/team/widget", false),
        ("git@git.example:team/widget.git#other", false),
        ("file:///team/widget", false),
        ("/team/widget", false),
    ] {
        source.repo_url = Some(url.to_owned().into());
        assert_eq!(source.remote().is_some(), valid, "{url}");
    }
}

#[test]
fn a_project_confirmation_is_bound_to_the_reviewed_bot_session_and_checkouts() {
    let mut record = json!({
        "id":"bot", "name":"Bot", "serverId":"home", "sessionId":"chat", "workspaceId":"workspace",
        "harnessId":"agent", "createdAt":"2026-01-01",
        "projects":[{"projectId":"one", "folderName":"first", "branch":"original", "path":"/bot/first"}]
    });
    let bot: Bot = serde_json::from_value(record.clone()).unwrap();
    record["projects"][0]["branch"] = json!("replacement");
    let replaced_checkout: Bot = serde_json::from_value(record).unwrap();
    assert!(bot.require_same_projects(&replaced_checkout).is_err());
    assert!(bot.require_machine("home").is_ok());
    assert!(bot.require_machine("other").is_err());
    assert!(bot.require_same_projects(&bot).is_ok());
    let mut edited = bot.clone();
    edited.projects[0].folder_name = "moved".into();
    assert!(bot.require_same_projects(&edited).is_err());
    edited.projects.clear();
    assert!(bot.require_same_projects(&edited).is_err());
    let mut replacement = bot.clone();
    replacement.session_id = "different".into();
    assert!(bot.require_same_projects(&replacement).is_err());
    let mut archived = bot.clone();
    archived.is_archived = true;
    assert!(bot.require_same_projects(&archived).is_err());
}

#[test]
fn unpublished_git_checkouts_offer_publication_before_bot_setup() {
    let mut source = project("peer", "widget", "widget");
    assert_eq!(source.setup_label(), Some("Set Up…"));
    source.repo_key = None;
    source.repo_url = None;
    assert_eq!(source.setup_label(), Some("Publish & Set Up…"));
    source.locations[0].is_git_repository = false;
    assert!(source.setup_label().is_none());
    source.locations[0].is_git_repository = true;
    source.locations.push(source.locations[0].clone());
    assert!(source.setup_label().is_none());
}

#[test]
fn unsafe_or_incomplete_remote_metadata_never_offers_publication() {
    let mut source = project("peer", "widget", "widget");
    source.repo_url = None;
    assert!(source.setup_label().is_none());
    source.repo_key = None;
    for url in [
        "",
        "file:///opt/source",
        "https://name:token@example.org/widget",
    ] {
        source.repo_url = Some(url.to_owned().into());
        assert!(source.setup_label().is_none());
    }
}

#[test]
fn bot_membership_confirmation_rejects_a_recreated_or_repointed_source() {
    let original = project("home", "widget", "widget");
    let mut recreated = original.clone();
    recreated.created_at = "2026-02-01".into();
    assert!(original.require_current(&[recreated]).is_err());
    let mut changed = original.clone();
    changed.repo_url = Some("https://git.example/team/widget".to_owned().into());
    assert!(original.require_current(&[changed]).is_err());
}
