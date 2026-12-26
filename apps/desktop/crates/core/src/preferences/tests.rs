use super::*;
use serde_json::json;

const DEVICE: Uuid = Uuid::from_u128(0xabc);
const GROUPING: &str = "sidebar.grouping";
const PINS: &str = "sidebar.pinnedWorkspaces";
const PROJECTS: &str = "composer.favoriteProjects";
const MODELS: &str = "composer.favoriteModels";

fn entry(key: &str, value: Value, wall: i64) -> Value {
    json!({"key":key, "value":value, "timestamp":{"wallMs":wall, "counter":0, "deviceId":"peer"}})
}

fn document(entries: Value) -> Result<Preferences> {
    Ok(serde_json::from_value(
        json!({"namespace":"client-preferences", "entries":entries}),
    )?)
}

fn pending(known: &Preferences, current: &Preferences, edits: &Changes) -> Result<Value> {
    Ok(serde_json::to_value(
        edits.prepare(known, current, DEVICE, 100)?,
    )?)
}

#[test]
fn a_read_never_seeds_local_defaults_or_echoes_unknown_preferences() -> Result<()> {
    let server = document(json!([
        entry("sidebar.listExpanded", json!(true), 4),
        entry("sidebar.rowDetail.worktree", json!(false), 8),
        entry(
            "sidebar.rowDetails",
            json!(["status", "worktree", "future"]),
            5
        ),
        entry("composer.recentModels", json!([]), 10)
    ]))?;
    assert_eq!(
        server.get("sidebar.rowDetail.worktree"),
        Some(&json!(false))
    );
    assert_eq!(
        server.get("sidebar.rowDetails"),
        Some(&json!(["status", "worktree", "future"]))
    );
    assert!(server.get(GROUPING).is_none() && !server.is_deleted(GROUPING));
    let mut edits = Changes::default();
    for key in [
        "sidebar.listExpanded",
        "sidebar.collapsedGroups",
        "composer.recentModels",
        "settings",
        "harness-credentials",
    ] {
        assert!(server.get(key).is_none());
        assert!(edits.record(key, None, Some(json!(true))).is_err());
    }
    assert!(edits.is_empty());
    assert_eq!(pending(&server, &server, &edits)?, json!({"entries":[]}));
    assert!(
        serde_json::from_value::<Preferences>(json!({"namespace":"settings","entries":[]}))
            .is_err()
    );
    Ok(())
}

#[test]
fn writes_only_changed_keys_in_order_after_the_whole_namespace_clock() -> Result<()> {
    let mut future = entry("future.preference", json!("opaque"), 5000);
    future["timestamp"]["counter"] = json!(8);
    let server = document(json!([
        future,
        entry(GROUPING, json!("machine"), 2),
        entry("sidebar.rowDetail.branch", json!(true), 9)
    ]))?;
    let mut edits = Changes::default();
    edits.record("sidebar.rowDetail.branch", Some(json!(true)), None)?;
    edits.record(GROUPING, Some(json!("machine")), Some(json!("project")))?;
    edits.record(PROJECTS, None, Some(json!(["no-project", "repo|one"])))?;
    assert_eq!(
        pending(&server, &server, &edits)?,
        json!({"entries":[
            {"key":"composer.favoriteProjects","value":["no-project","repo|one"],
             "timestamp":{"wallMs":5000,"counter":9,"deviceId":"00000000-0000-0000-0000-000000000abc"}},
            {"key":"sidebar.grouping","value":"project","timestamp":{"wallMs":5000,"counter":10,"deviceId":DEVICE}},
            {"key":"sidebar.rowDetail.branch","value":null,"deleted":true,
             "timestamp":{"wallMs":5000,"counter":11,"deviceId":DEVICE}}
        ]})
    );
    Ok(())
}

#[test]
fn older_reads_and_equal_stamps_cannot_resurrect_tombstones() -> Result<()> {
    let mut removed = entry(PINS, Value::Null, 20);
    removed["deleted"] = json!(true);
    removed["timestamp"]["deviceId"] = json!("z");
    let mut server = document(json!([
        entry(PINS, json!(["a"]), 20),
        removed,
        entry(PINS, json!(["b"]), 20)
    ]))?;
    assert!(server.is_deleted(PINS) && server.get(PINS).is_none());
    let mut same_stamp = removed.clone();
    same_stamp["value"] = json!(["stale"]);
    same_stamp["deleted"] = json!(false);
    assert!(!server.merge(document(json!([same_stamp]))?));
    assert!(!server.merge(document(json!([entry(PINS, json!(["a"]), 19)]))?));
    let mut newer = entry(PINS, json!(["new"]), 20);
    newer["timestamp"]["counter"] = json!(1);
    assert!(server.merge(document(json!([newer]))?));
    assert_eq!(server.get(PINS), Some(&json!(["new"])));
    assert!(!server.is_deleted(PINS));
    Ok(())
}

#[test]
fn newer_identical_values_advance_the_clock_without_reporting_ui_changes() -> Result<()> {
    let mut server = document(json!([entry(GROUPING, json!("flat"), 1)]))?;
    assert!(!server.merge(document(json!([entry(GROUPING, json!("flat"), 100)]))?));
    let mut edits = Changes::default();
    edits.record(GROUPING, Some(json!("flat")), Some(json!("project")))?;
    assert_eq!(
        pending(&server, &server, &edits)?["entries"][0]["timestamp"]["counter"],
        1
    );
    edits.record(GROUPING, Some(json!("project")), Some(json!("flat")))?;
    edits.record(PINS, Some(json!([])), Some(json!([])))?;
    assert!(edits.is_empty());
    Ok(())
}

#[test]
fn a_refresh_does_not_turn_a_stale_edit_into_an_explicit_reset_of_a_tombstone() -> Result<()> {
    let mut removal = entry(GROUPING, Value::Null, 300);
    removal["deleted"] = json!(true);
    let cleared = document(json!([removal]))?;
    let mut stale = Changes::default();
    stale.record(GROUPING, Some(json!("machine")), Some(json!("flat")))?;
    assert_eq!(pending(&cleared, &cleared, &stale)?, json!({"entries":[]}));

    let mut explicit = Changes::default();
    explicit.record(GROUPING, None, Some(json!("flat")))?;
    let body = pending(&cleared, &cleared, &explicit)?;
    assert_eq!(body["entries"][0]["value"], "flat");
    assert_eq!(body["entries"][0]["timestamp"]["counter"], 1);
    Ok(())
}

#[test]
fn newer_builds_can_own_a_value_without_an_older_client_destroying_it() -> Result<()> {
    let server = document(json!([
        entry(GROUPING, json!("new-mode"), 9),
        entry("sidebar.rowDetail.status", json!(1), 8),
        entry(PROJECTS, json!(["repo|one", {"future":true}]), 10),
        entry(
            MODELS,
            json!([{"harnessID":"h","modelValue":"m","extra":true}]),
            11
        )
    ]))?;
    let mut edits = Changes::default();
    for (key, local) in [
        (GROUPING, json!("project")),
        ("sidebar.rowDetail.status", json!(true)),
        (PROJECTS, json!(["no-project"])),
        (MODELS, json!([{"harnessID":"h","modelValue":"m"}])),
    ] {
        assert!(server.is_unsupported(key) && !server.is_deleted(key));
        assert!(server.get(key).is_none());
        edits.record(key, None, Some(local))?;
    }
    edits.record(PINS, None, Some(json!(["A"])))?;
    let entries = pending(&server, &server, &edits)?;
    assert_eq!(
        entries["entries"],
        json!([{
            "key":PINS,"value":["A"],"timestamp":{"wallMs":100,"counter":0,"deviceId":DEVICE}
        }])
    );
    Ok(())
}

#[test]
fn first_explicit_edit_preserves_existing_favorites_and_pins() -> Result<()> {
    let empty = Preferences::default();
    for (key, keep, add) in [
        (PINS, json!("A"), json!("B")),
        (PROJECTS, json!("old"), json!("new")),
        (
            MODELS,
            json!({"harnessID":"h","modelValue":"old"}),
            json!({"harnessID":"h","modelValue":"new"}),
        ),
    ] {
        let mut changes = Changes::default();
        changes.record(key, Some(json!([keep])), Some(json!([keep, add])))?;
        let written = pending(&empty, &empty, &changes)?;
        assert_eq!(written["entries"][0]["value"], json!([keep, add]), "{key}");
        let observed = document(written["entries"].clone())?;
        assert_eq!(pending(&empty, &observed, &changes)?, json!({"entries":[]}));

        let mut cleared = entry(key, Value::Null, 10);
        cleared["deleted"] = json!(true);
        let cleared = document(json!([cleared]))?;
        assert_eq!(
            pending(&empty, &cleared, &changes)?["entries"][0]["value"],
            json!([add])
        );
    }
    Ok(())
}

#[test]
fn a_peer_edit_survives_a_local_toggle_based_on_an_older_view() -> Result<()> {
    let known = document(json!([
        entry(GROUPING, json!("flat"), 1),
        entry(PROJECTS, json!(["old", "removed", "foreign"]), 2)
    ]))?;
    let fresh = document(json!([
        entry(GROUPING, json!("machine"), 3),
        entry(PROJECTS, json!(["foreign", "old", "peer"]), 4)
    ]))?;
    let mut edits = Changes::default();
    edits.record(GROUPING, Some(json!("flat")), Some(json!("project")))?;
    edits.record(
        PROJECTS,
        Some(json!(["old", "removed"])),
        Some(json!(["removed", "added"])),
    )?;
    let body = pending(&known, &fresh, &edits)?;
    assert_eq!(
        body["entries"],
        json!([{
            "key":PROJECTS,"value":["foreign","peer","added"],"timestamp":{"wallMs":100,"counter":0,"deviceId":DEVICE}
        }])
    );
    assert_eq!(pending(&fresh, &fresh, &edits)?, body);
    Ok(())
}

#[test]
fn removing_a_list_deletes_only_visible_members_until_the_last_member() -> Result<()> {
    let one = json!({"harnessID":"one","modelValue":"shared"});
    let other = json!({"harnessID":"two","modelValue":"shared"});
    let server = document(json!([entry(MODELS, json!([one, other]), 1)]))?;
    let mut partial = Changes::default();
    partial.record(MODELS, Some(json!([one])), None)?;
    let body = pending(&server, &server, &partial)?;
    assert_eq!(body["entries"][0]["value"], json!([other]));
    let mut all = Changes::default();
    all.record(MODELS, Some(json!([one, other])), None)?;
    let body = pending(&server, &server, &all)?;
    assert_eq!(body["entries"][0]["deleted"], true);
    assert!(body["entries"][0]["value"].is_null());
    Ok(())
}

#[test]
fn an_already_applied_favorite_does_not_rewrite_another_machines_list() -> Result<()> {
    let server = document(json!([entry(
        PROJECTS,
        json!(["other", "other", "repo|one"]),
        5
    )]))?;
    let mut edits = Changes::default();
    edits.record(PROJECTS, Some(json!([])), Some(json!(["repo|one"])))?;
    assert_eq!(pending(&server, &server, &edits)?, json!({"entries":[]}));
    Ok(())
}

#[test]
fn reordering_shown_groups_keeps_hidden_slots_and_deduplicates_new_groups() -> Result<()> {
    for key in ["sidebar.machineOrder", "sidebar.projectOrder"] {
        let server = document(json!([entry(key, json!(["a", "hidden", "c", "a"]), 1)]))?;
        let mut edits = Changes::default();
        edits.record(
            key,
            Some(json!(["a", "c"])),
            Some(json!(["d", "c", "a", "d"])),
        )?;
        let body = pending(&server, &server, &edits)?;
        assert_eq!(
            body["entries"][0]["value"],
            json!(["d", "hidden", "c", "a"])
        );
        let updated = document(body["entries"].clone())?;
        assert_eq!(pending(&server, &updated, &edits)?, json!({"entries":[]}));
    }
    Ok(())
}

#[test]
fn reordering_two_rows_preserves_an_independent_peer_move_and_removal() -> Result<()> {
    let key = "sidebar.projectOrder";
    let before = json!(["a", "b", "c", "d", "gone"]);
    let known = document(json!([entry(key, before.clone(), 1)]))?;
    let fresh = document(json!([entry(
        key,
        json!(["a", "hidden", "b", "d", "c"]),
        2
    )]))?;
    let mut edits = Changes::default();
    edits.record(key, Some(before), Some(json!(["b", "a", "c", "d", "gone"])))?;
    let body = pending(&known, &fresh, &edits)?;
    assert_eq!(
        body["entries"][0]["value"],
        json!(["b", "hidden", "a", "d", "c"])
    );
    assert_eq!(pending(&fresh, &fresh, &edits)?, body);

    let mut tombstone = entry(key, Value::Null, 3);
    tombstone["deleted"] = json!(true);
    let cleared = document(json!([tombstone]))?;
    assert_eq!(pending(&known, &cleared, &edits)?, json!({"entries":[]}));
    Ok(())
}

#[test]
fn hidden_groups_in_a_saved_order_do_not_shift_the_visible_drag_indices() -> Result<()> {
    let key = "sidebar.machineOrder";
    let saved = json!(["hidden", "a", "b"]);
    let server = document(json!([entry(key, saved.clone(), 1)]))?;
    let mut edits = Changes::default();
    edits.record(key, Some(saved), Some(json!(["b", "a"])))?;
    let body = pending(&server, &server, &edits)?;
    assert_eq!(body["entries"][0]["value"], json!(["hidden", "b", "a"]));
    Ok(())
}

#[test]
fn oversized_or_invalid_values_cannot_be_written_or_silently_truncated() -> Result<()> {
    let mut edits = Changes::default();
    assert!(edits.record(GROUPING, None, Some(json!("future"))).is_err());
    assert!(
        edits
            .record(
                MODELS,
                None,
                Some(json!([{"harnessId":"one","modelValue":"a"}]))
            )
            .is_err()
    );
    assert!(
        edits
            .record(PINS, None, Some(json!(["x".repeat(4097)])))
            .is_err()
    );
    let full: Vec<_> = (0..4096).map(|i| i.to_string()).collect();
    let server = document(json!([entry(PINS, json!(full), 1)]))?;
    edits.record(PINS, None, Some(json!(["additional"])))?;
    assert!(pending(&server, &server, &edits).is_err());
    let mut unsafe_stamp = entry(GROUPING, json!("flat"), 300);
    unsafe_stamp["timestamp"]["counter"] = json!(9_007_199_254_740_991i64);
    let exhausted = document(json!([unsafe_stamp]))?;
    assert!(pending(&exhausted, &exhausted, &edits).is_err());
    assert!(document(json!([entry(PINS, json!([]), 9_007_199_254_740_992)])).is_err());
    Ok(())
}

#[test]
fn failed_flush_and_subsequent_undo_retain_only_independent_edits() -> Result<()> {
    let mut writing = Changes::default();
    writing.record(GROUPING, Some(json!("flat")), Some(json!("project")))?;
    let mut newer = Changes::default();
    newer.record(GROUPING, Some(json!("project")), Some(json!("flat")))?;
    newer.record(PINS, Some(json!([])), Some(json!(["new"])))?;
    writing.append(newer);
    assert!(!writing.pending(GROUPING));
    let known = document(json!([]))?;
    let body = pending(&known, &known, &writing)?;
    assert_eq!(body["entries"].as_array().unwrap().len(), 1);
    assert_eq!(body["entries"][0]["key"], PINS);
    Ok(())
}

#[test]
fn combining_failed_writes_keeps_the_original_membership_baseline() -> Result<()> {
    let mut writing = Changes::default();
    writing.record(PINS, Some(json!(["A"])), Some(json!(["A", "B"])))?;
    let mut newer = Changes::default();
    newer.record(PINS, Some(json!(["A", "B"])), Some(json!(["B", "C"])))?;
    writing.append(newer);
    let known = document(json!([entry(PINS, json!(["A"]), 1)]))?;
    let peer = document(json!([entry(PINS, json!(["A", "hidden"]), 2)]))?;
    assert_eq!(
        pending(&known, &peer, &writing)?["entries"][0]["value"],
        json!(["hidden", "B", "C"])
    );
    Ok(())
}
