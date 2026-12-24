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
    let mut binding = Binding::bind(&record, Scope::Uncommitted).unwrap();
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
    let mut binding = Binding::bind(&first, Scope::Branch).unwrap();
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
    let mut binding = Binding::bind(&pane(1, json!({"mode":"branch"})), Scope::Branch).unwrap();
    let mut local = binding.initial();
    local.viewed.0.insert("one".into(), "1..2".into());
    let sent = patch(&mut binding, &local);
    local.viewed.0.clear();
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
        json!({"mode":"lastTurn","viewed":{}})
    );
}

#[test]
fn concurrent_remote_marks_and_comparison_survive_an_in_flight_patch() {
    let mut binding = Binding::bind(&pane(1, json!({})), Scope::Branch).unwrap();
    let mut local = binding.initial();
    local.viewed.0.insert("local".into(), "1..2".into());
    let sent = patch(&mut binding, &local);
    let remote = pane(
        2,
        json!({"viewed":{"remote":"3..4"},"mode":"staged","base":"main"}),
    );
    let merged = binding.receive(&remote, &local).unwrap();
    let ack = pane(3, sent);
    let merged = binding.receive(&ack, &merged).unwrap();
    binding.finish();
    let expected = json!({"mode":"staged","base":"main","viewed":{"local":"1..2","remote":"3..4"}});
    assert_eq!(patch(&mut binding, &merged), expected);
    let confirmed = binding.receive(&pane(4, expected), &merged).unwrap();
    binding.finish();
    assert!(binding.begin(&confirmed).is_none());
}

#[test]
fn successive_remote_updates_during_one_write_can_remove_a_remote_mark() {
    let mut binding = Binding::bind(&pane(1, json!({})), Scope::Branch).unwrap();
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
        json!({"mode":"unstaged","viewed":{"mine":"1..2"}})
    );
}
