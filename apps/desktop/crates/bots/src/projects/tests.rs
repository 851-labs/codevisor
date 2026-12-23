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
