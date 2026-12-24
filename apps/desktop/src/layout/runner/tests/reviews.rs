use super::*;

fn metadata(pane: &Pane) -> Value {
    serde_json::from_str(pane.metadata.as_deref().unwrap()).unwrap()
}

#[test]
fn review_updates_survive_navigation_refresh_profile_restore_and_returning_to_all_files() {
    let mut nav = snapshot();
    let mut tabs = RunnerTabs::default();
    let original = tabs
        .write("host", &mut nav, "ws", FIRST, Review(None), None)
        .unwrap();
    let selection = json!({
        "schemaVersion":1, "path":"/repo/src/lib.rs", "mode":"lastTurn",
        "base":"origin/release/v1", "viewed":{"src/lib.rs":"1..2", "other":"3..4"}
    });
    let content = RunnerContent::review(&selection.to_string(), false).unwrap();
    let selected = tabs
        .write("host", &mut nav, "ws", FIRST, content, Some(&original))
        .unwrap();
    assert_eq!(selected.revision, original.revision + 1);
    assert_eq!(nav.pane(FIRST), Some(&selected));
    assert!(!tabs.remove(&mut nav, &original));
    nav = snapshot();
    tabs.project_for("host", &mut nav);
    assert_eq!(nav.pane(FIRST), Some(&selected));

    let saved = serde_json::to_value(&tabs).unwrap();
    assert_eq!(saved[0]["content"]["review"], selection);
    let mut restored: RunnerTabs = serde_json::from_value(saved).unwrap();
    nav = snapshot();
    restored.project_for("host", &mut nav);
    let current = nav.pane(FIRST).unwrap().clone();
    assert_eq!(metadata(&current), selection);
    let all = json!({"schemaVersion":1, "mode":"uncommitted", "viewed":{}});
    let content = RunnerContent::review(&all.to_string(), false).unwrap();
    let updated = restored
        .write("host", &mut nav, "ws", FIRST, content, Some(&current))
        .unwrap();
    assert_eq!(metadata(&updated), all);
    assert_eq!(updated.id, FIRST);
    assert!(restored.owns(&updated));
    assert!(restored.remove(&mut nav, &updated));
    assert!(nav.pane(FIRST).is_none());
}

#[test]
fn legacy_home_paths_can_reopen_without_allowing_relative_picker_targets() {
    let mut tabs: RunnerTabs = serde_json::from_value(json!([
        {"workspace":"ws","id":FIRST,"content":{"review":"~/repo/a"}}
    ]))
    .unwrap();
    let mut nav = snapshot();
    tabs.project_for("host", &mut nav);
    let pane = nav.pane(FIRST).unwrap().clone();
    assert!(tabs.remove(&mut nav, &pane));
    let saved = pane.metadata.as_deref().unwrap();
    assert!(RunnerContent::review(saved, false).is_none());
    let content = RunnerContent::review(saved, true).unwrap();
    let reopened = tabs
        .write("host", &mut nav, "ws", SECOND, content, None)
        .unwrap();
    assert_eq!(
        metadata(&reopened),
        json!({"schemaVersion":1,"path":"~/repo/a"})
    );
    assert!(
        RunnerContent::review(
            r#"{"schemaVersion":1,"path":"~/repo/a","mode":"branch"}"#,
            true
        )
        .is_none()
    );
}

#[test]
fn only_the_live_local_review_can_write_its_next_revision() {
    let mut nav = snapshot();
    let mut tabs = RunnerTabs::default();
    let original = tabs
        .write("host", &mut nav, "ws", FIRST, Review(None), None)
        .unwrap();
    let file = tabs
        .write("host", &mut nav, "ws", SECOND, File("/repo/a".into()), None)
        .unwrap();
    let staged = RunnerContent::review(r#"{"schemaVersion":1,"mode":"staged"}"#, false).unwrap();
    let live = tabs
        .write("host", &mut nav, "ws", FIRST, staged, Some(&original))
        .unwrap();
    let next = RunnerContent::review(r#"{"schemaVersion":1,"mode":"unstaged"}"#, false).unwrap();
    for (device, before, content) in [
        ("host", &original, next.clone()),
        ("guest", &live, next.clone()),
        ("host", &file, next.clone()),
        ("host", &live, File("/repo/b".into())),
    ] {
        assert!(
            tabs.write(device, &mut nav, "ws", &before.id, content, Some(before))
                .is_none()
        );
    }
    assert_eq!(nav.pane(FIRST), Some(&live));
    assert_eq!(nav.pane(SECOND), Some(&file));

    let mut replacement = live.clone();
    replacement.created_at = "2026-02-01".into();
    nav.panes.push(replacement.clone());
    assert!(
        tabs.write("host", &mut nav, "ws", FIRST, next.clone(), Some(&live))
            .is_none()
    );
    nav.panes.retain(|pane| pane != &live);
    assert!(
        tabs.write("host", &mut nav, "ws", FIRST, next, Some(&replacement))
            .is_none()
    );
    assert_eq!(nav.pane(FIRST), Some(&replacement));
    assert!(tabs.owns(&live));
}

#[test]
fn invalid_review_metadata_cannot_enter_a_new_tab_or_displace_a_valid_saved_tab() {
    let mut rows = Vec::new();
    for invalid in [
        json!({"mode":"branch"}),
        json!({"schemaVersion":2,"mode":"staged"}),
        json!({"schemaVersion":1,"mode":"last_turn"}),
        json!({"schemaVersion":1,"mode":{"branch":null}}),
        json!({"schemaVersion":1,"path":"relative"}),
        json!({"schemaVersion":1,"path":"~/repo/a"}),
        json!({"schemaVersion":1,"path":"/repo/"}),
        json!({"schemaVersion":1,"path":"/repo/../other"}),
        json!({"schemaVersion":1,"path":"/repo/a\n"}),
        json!({"schemaVersion":1,"base":"-option"}),
        json!({"schemaVersion":1,"base":"main\n"}),
        json!({"schemaVersion":1,"viewed":["a"]}),
        json!({"schemaVersion":1,"viewed":{"a":true}}),
        json!({"schemaVersion":1,"viewed":{"a":""}}),
        json!({"schemaVersion":1,"viewed":{"/repo/a":"1..2"}}),
        json!({"schemaVersion":1,"viewed":{"../a":"1..2"}}),
        json!({"schemaVersion":1,"mode":"branch","resourceId":"other"}),
    ] {
        assert!(
            RunnerContent::review(&invalid.to_string(), false).is_none(),
            "{invalid}"
        );
        rows.push(json!({"workspace":"ws","id":FIRST,"content":{"review":invalid}}));
    }
    assert!(RunnerContent::review(r#""/repo/a""#, false).is_none());
    let all = json!({"schemaVersion":1,"mode":"uncommitted"});
    rows.push(json!({"workspace":"ws","id":FIRST,"content":{"review":all}}));
    let mut tabs: RunnerTabs = serde_json::from_value(Value::Array(rows)).unwrap();
    let mut nav = snapshot();
    tabs.project_for("host", &mut nav);
    assert_eq!(metadata(nav.pane(FIRST).unwrap()), all);
}
