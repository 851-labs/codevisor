use super::*;

fn pane(path: Option<&str>, mode: &str) -> Pane {
    serde_json::from_value(json!({
        "id":"change","workspaceId":"ws","providerId":"codevisor","paneType":"review","title":"Changes",
        "revision":1,"createdAt":"","checkoutId":"main",
        "metadata":json!({"schemaVersion":1,"mode":mode,"path":path,"viewed":[{"path":"b","fingerprint":"v1"}]}).to_string()
    })).unwrap()
}

#[test]
fn workspace_change_count_targets_uncommitted_files_without_stealing_the_branch_tab() {
    let all = Tab::changes(Some("main"), None);
    let body = all.clone().body();
    assert_eq!(body["checkoutId"], "main");
    let meta: serde_json::Value = serde_json::from_str(body["metadata"].as_str().unwrap()).unwrap();
    assert_eq!(meta, json!({"schemaVersion":1,"mode":"uncommitted"}));
    assert!(all.matches_file(&pane(None, "uncommitted"), "/main"));
    assert!(!all.matches_file(&pane(None, "branch"), "/main"));
    assert!(!all.matches_file(&pane(Some("/main/a"), "uncommitted"), "/main"));
    assert!(
        Tab::new("review", "Changes")
            .body()
            .get("metadata")
            .is_none()
    );
}

#[test]
fn legacy_root_selections_keep_their_comparison_and_relative_paths_match_absolute_targets() {
    let all = Tab::changes(Some("main"), None);
    assert!(all.matches_file(&pane(Some("/main"), "uncommitted"), "/main"));
    assert!(!all.matches_file(&pane(Some("/main"), "staged"), "/main"));
    let single = Tab::changes(Some("main"), Some("/main/nested/file.rs"));
    assert!(single.matches_file(&pane(Some("nested/file.rs"), "uncommitted"), "/main"));
}

#[test]
fn changed_path_and_checkout_determine_which_review_can_be_reused() {
    let tab = Tab::changes(Some("main"), Some("/main/b"));
    assert!(!tab.matches_file(&pane(Some("/main/a"), "uncommitted"), "/main"));
    assert!(!tab.matches_file(&pane(Some("/main/b"), "staged"), "/main"));
    let mut updated = pane(Some("/main/b"), "uncommitted");
    assert!(tab.matches_file(&updated, "/main"));
    updated.checkout_id = Some("peer".into());
    assert!(!tab.matches_file(&updated, "/main"));
}

#[test]
fn all_files_including_legacy_root_targets_omit_the_file_name() {
    let title = |path| Target::read(pane(path, "uncommitted").metadata.as_deref()).title("/main");
    assert_eq!(title(None), None);
    assert_eq!(title(Some("/main")), None);
    assert_eq!(
        title(Some("/main/docs/example.rs")).as_deref(),
        Some("Changes · example.rs")
    );
}
