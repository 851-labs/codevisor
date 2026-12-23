use super::*;
use serde_json::json;

#[test]
fn selected_projects_use_active_git_projects_in_checkout_order_and_include_the_pending_addition() {
    let bot: Bot = serde_json::from_value(json!({
        "id": "bot", "name": "Bot", "sessionId": "s", "workspaceId": "w",
        "harnessId": "cli", "createdAt": "2026-01-01",
        "projects": [
            {"projectId":"B","folderName":"folder-b"},
            {"projectId":"missing","folderName":"offline"},
            {"projectId":"nongit","folderName":"files"},
            {"projectId":"a","folderName":"folder-a"}
        ]
    }))
    .unwrap();
    let projects: Vec<Project> = ["a", "b", "c", "nongit"]
        .into_iter()
        .map(|id| {
            serde_json::from_value(json!({
            "id":id,"name":format!("Project {id}"), "origin":"codevisor","createdAt":"2026-01-01",
            "locations":[{"folderPath":id,"isGitRepository":id!="nongit"}]
        })).unwrap()
        })
        .collect();
    let names = |pending| {
        selected_projects(&bot, Some(&projects), pending)
            .map(|(_, name)| name.to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(names(None), ["Project b", "Project a"]);
    assert_eq!(names(Some("C")), ["Project b", "Project a", "Project c"]);
    assert_eq!(names(Some("b")), ["Project b", "Project a"]);
    assert!(selected_projects(&bot, Some(&[]), None).next().is_none());
    assert_eq!(
        selected_projects(&bot, None, None).next(),
        Some(("B", "folder-b"))
    );
}
