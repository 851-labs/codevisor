use super::*;
use crate::{git::Snapshot, review::files::Prepared};

fn pane(revision: u64, metadata: Value) -> Pane {
    serde_json::from_value(json!({
        "workspaceId":"space/a", "id":"review?1", "paneType":"review",
        "providerId":"codevisor", "title":"Changes", "createdAt":"today",
        "metadata":metadata.to_string(), "revision":revision
    }))
    .unwrap()
}

fn bind(record: &Pane, fallback: Scope) -> Binding {
    Binding::bind(record, fallback, "/repo", false).unwrap()
}

fn patch(binding: &mut Binding, local: &Preferences) -> Value {
    let (route, body) = binding.begin(local).unwrap();
    assert_eq!(route, "/v1/workspaces/space%2Fa/panes/review%3F1");
    assert_eq!(body.as_object().unwrap().len(), 1);
    serde_json::from_str(body["metadata"].as_str().unwrap()).unwrap()
}

#[test]
fn a_file_target_survives_marking_and_pruning_uses_the_entire_comparison() {
    let record = pane(
        1,
        json!({"schemaVersion":1, "path":"/repo/a", "viewed":{"gone":"0..1", "b":"5..6"}}),
    );
    let mut binding = bind(&record, Scope::Uncommitted);
    let mut prefs = binding.initial();
    assert!(binding.begin(&prefs).is_none());
    let data: Snapshot = serde_json::from_value(json!({
        "repositoryRoot":"/repo", "revision":"r", "truncated":false, "files":[
            {"path":"a","status":"added","fingerprint":"0..2","newText":"new"},
            {"path":"b","status":"modified","fingerprint":"5..6","omitted":"binary"}
        ]
    }))
    .unwrap();
    let visible = Prepared::build(&data.files[..1], &Prepared::default()).unwrap();
    prefs.viewed.toggle(visible.find("a").unwrap(), &data);
    assert_eq!(
        patch(&mut binding, &prefs),
        json!({
            "schemaVersion":1, "path":"/repo/a", "mode":"uncommitted", "viewed":{"b":"5..6","a":"0..2"}
        })
    );
}

#[test]
fn incoming_marks_collapse_and_expand_only_changed_rows_without_echoing() {
    let data: Snapshot = serde_json::from_value(json!({
        "repositoryRoot":"/repo", "revision":"r", "truncated":false, "files":[
            {"path":"a","status":"added","fingerprint":"0..2","newText":"new"},
            {"path":"b","status":"modified","fingerprint":"5..6","omitted":"binary"},
            {"path":"c","status":"added","fingerprint":"0..3","newText":"third"}
        ]
    }))
    .unwrap();
    let visible = Prepared::build(&data.files, &Prepared::default()).unwrap();
    let first = pane(7, json!({"mode":"staged","viewed":{"a":"0..2","c":"0..3"}}));
    let mut binding = bind(&first, Scope::Branch);
    let old = binding.initial();
    let changed = pane(
        8,
        json!({"mode":"staged","viewed":{"a":"0..1","b":"5..6","c":"0..3"}}),
    );
    let next = binding.receive(&changed, &old).unwrap();
    assert!(next.same_comparison(&old));
    let (collapse, expand) = next.viewed.reconcile(&old.viewed, &visible, &visible);
    assert_eq!(collapse, vec![gpui::SharedString::from("b")]);
    assert_eq!(expand, vec![gpui::SharedString::from("a")]);
    assert!(binding.begin(&next).is_none());
    assert!(binding.receive(&first, &next).is_none());
    let mut wrong = pane(9, json!({}));
    wrong.id = "other".into();
    assert!(binding.receive(&wrong, &next).is_none());
    let legacy = pane(9, json!({"mode":"future","base":"main"}));
    let legacy = binding.receive(&legacy, &next).unwrap();
    assert!(!legacy.same_comparison(&next));
    assert_eq!(legacy.mode, Scope::Branch);
    assert_eq!(legacy.base.as_deref(), Some("main"));
    assert!(legacy.viewed.0.is_empty());
}

#[test]
fn rapid_local_changes_are_serialized_across_a_navigation_echo_and_stale_ack() {
    let mut binding = bind(
        &pane(1, json!({"mode":"branch","path":"/repo/a"})),
        Scope::Branch,
    );
    let mut local = binding.initial();
    local.viewed.0.insert("one".into(), "1..2".into());
    local.path = Some("/repo/b".into());
    let sent = patch(&mut binding, &local);
    assert_eq!(sent["path"], "/repo/b");
    local.viewed.0.clear();
    local.path = None;
    local.mode = Scope::LastTurn;
    assert!(binding.begin(&local).is_none());
    let echo = pane(2, sent);
    assert!(binding.validate(&pane(1, json!({}))).is_err());
    assert!(binding.validate(&echo).is_ok());
    let local = binding.receive(&echo, &local).unwrap();
    assert!(binding.receive(&echo, &local).is_none());
    binding.finish();
    assert_eq!(
        patch(&mut binding, &local),
        json!({"schemaVersion":1,"mode":"lastTurn","viewed":{}})
    );
}

#[test]
fn concurrent_remote_marks_and_comparison_survive_an_in_flight_patch() {
    let mut binding = bind(&pane(1, json!({})), Scope::Branch);
    let mut local = binding.initial();
    local.viewed.0.insert("local".into(), "1..2".into());
    let sent = patch(&mut binding, &local);
    let remote = pane(
        2,
        json!({"path":"/repo/b","viewed":{"remote":"3..4"},"mode":"staged","base":"main","layout":{"split":true}}),
    );
    let merged = binding.receive(&remote, &local).unwrap();
    let ack = pane(3, sent);
    let merged = binding.receive(&ack, &merged).unwrap();
    binding.finish();
    let expected = json!({
        "schemaVersion":1,"path":"/repo/b","mode":"staged","base":"main",
        "viewed":{"local":"1..2","remote":"3..4"},"layout":{"split":true}
    });
    assert_eq!(patch(&mut binding, &merged), expected);
    let confirmed = binding.receive(&pane(4, expected), &merged).unwrap();
    binding.finish();
    assert!(binding.begin(&confirmed).is_none());
}

#[test]
fn successive_remote_updates_during_one_write_can_remove_a_remote_mark() {
    let mut binding = bind(&pane(1, json!({})), Scope::Branch);
    let mut local = binding.initial();
    local.viewed.0.insert("mine".into(), "1..2".into());
    let sent = patch(&mut binding, &local);
    let first = pane(2, json!({"mode":"staged","viewed":{"other":"2..3"}}));
    let merged = binding.receive(&first, &local).unwrap();
    let second = pane(3, json!({"mode":"unstaged","viewed":{}}));
    let merged = binding.receive(&second, &merged).unwrap();
    let merged = binding.receive(&pane(4, sent), &merged).unwrap();
    binding.finish();
    assert_eq!(
        patch(&mut binding, &merged),
        json!({"schemaVersion":1,"mode":"unstaged","viewed":{"mine":"1..2"}})
    );
}

#[test]
fn remote_file_and_all_files_replace_an_unchanged_target_without_an_echo() {
    let mut binding = bind(&pane(1, json!({"path":"/repo/a"})), Scope::Branch);
    let initial = binding.initial();
    let file = binding
        .receive(&pane(2, json!({"path":"dir/b"})), &initial)
        .unwrap();
    assert_eq!(file.path.as_deref(), Some("/repo/dir/b"));
    assert!(binding.begin(&file).is_none());
    let all = binding.receive(&pane(3, json!({})), &file).unwrap();
    assert!(all.path.is_none());
    assert!(binding.begin(&all).is_none());
}

#[test]
fn root_and_invalid_targets_are_not_saved_as_file_paths() {
    for path in [
        json!(null),
        json!("/repo"),
        json!("/repo/"),
        json!("../a"),
        json!("a\0b"),
    ] {
        let record = pane(1, json!({"path":path, "mode":"staged", "custom":42}));
        let restored = bind(&record, Scope::Branch).initial();
        assert_eq!(
            serde_json::from_str::<Value>(&restored.metadata()).unwrap(),
            json!({"schemaVersion":1, "mode":"staged", "viewed":{}, "custom":42})
        );
    }
}

#[test]
fn local_pick_wins_a_competing_path_without_overwriting_remote_preferences() {
    let mut binding = bind(&pane(1, json!({"path":"/repo/a"})), Scope::Branch);
    let mut local = binding.initial();
    local.path = Some("/repo/b".into());
    let sent = patch(&mut binding, &local);
    let remote = pane(
        2,
        json!({
            "mode":"branch","base":"origin/next","path":"/repo/c","viewed":{"a":"1..2"},"custom":[1,2]
        }),
    );
    let merged = binding.receive(&remote, &local).unwrap();
    assert_eq!(merged.path.as_deref(), Some("/repo/b"));
    let merged = binding.receive(&pane(3, sent), &merged).unwrap();
    binding.finish();
    assert_eq!(
        patch(&mut binding, &merged),
        json!({
            "schemaVersion":1,"mode":"branch","base":"origin/next","path":"/repo/b",
            "viewed":{"a":"1..2"},"custom":[1,2]
        })
    );
}

#[test]
fn runner_restores_once_and_snapshots_edits_without_server_writes() {
    let initial = pane(
        1,
        json!({
            "schemaVersion":1,"mode":"staged","path":"/repo/a","viewed":{"a":"1..2"},"base":"main"
        }),
    );
    let mut binding = Binding::bind(&initial, Scope::Branch, "/repo", true).unwrap();
    let mut local = binding.initial();
    assert_eq!(local.mode, Scope::Staged);
    assert_eq!(local.path.as_deref(), Some("/repo/a"));
    local.path = None;
    local.mode = Scope::Uncommitted;
    assert!(
        binding
            .receive(&pane(2, json!({"path":"/repo/a"})), &local)
            .is_none()
    );
    assert!(binding.begin(&local).is_none());
    assert_eq!(
        serde_json::from_str::<Value>(&local.metadata()).unwrap(),
        json!({
            "schemaVersion":1,"mode":"uncommitted","base":"main","viewed":{"a":"1..2"}
        })
    );
}
