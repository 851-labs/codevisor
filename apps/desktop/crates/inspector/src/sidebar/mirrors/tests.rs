use super::{Mirror, MirrorState, removal::Check};
use serde_json::{Value, json};

fn record() -> Value {
    json!({"workspaceId":"work","machine":{"machineId":"computer","name":"Development PC"},
        "state":"synced","lastSyncedAt":"2026-10-08T14:35:02.235Z","path":"/work/mirrors/project",
        "pendingChanges":false,"skipped":[]})
}

fn read(record: Value) -> Mirror {
    serde_json::from_value(record).unwrap()
}

#[test]
fn status_never_claims_pending_or_skipped_changes_are_up_to_date() {
    let mut data = record();
    assert_eq!(read(data.clone()).status(), "Up to date");
    data["pendingChanges"] = json!(true);
    assert_eq!(read(data.clone()).status(), "Changes pending");
    data["state"] = json!("syncing");
    assert_eq!(read(data.clone()).status(), "Syncing…");
    data["state"] = json!("failed");
    data["error"] = json!("The other machine is offline");
    let failed = read(data.clone());
    assert_eq!(failed.status(), "Sync failed");
    assert!(failed.help().contains("offline"));
    data["state"] = json!("synced");
    data["pendingChanges"] = json!(false);
    data["skipped"] = json!(["large.bin"]);
    let skipped = read(data);
    assert_eq!(skipped.status(), "Files skipped");
    assert!(!skipped.help().contains("offline"));
    assert!(skipped.help().contains("large.bin"));
}

#[test]
fn a_replaced_destination_or_changed_snapshot_invalidates_an_open_confirmation() {
    let selected = read(record());
    assert!(selected.matches("work", &read(record())));
    assert!(!selected.matches("another", &read(record())));
    for (pointer, new) in [
        ("/workspaceId", json!("different")),
        ("/machine/machineId", json!("replacement")),
        ("/machine/name", json!("Second desktop")),
        ("/state", json!("failed")),
        ("/lastSyncedAt", json!("2026-10-08T14:35:12.235Z")),
        ("/path", json!("/replaced")),
        ("/path", Value::Null),
        ("/skipped", json!(["host.txt"])),
    ] {
        let mut updated = record();
        *updated.pointer_mut(pointer).unwrap() = new;
        assert!(!selected.matches("work", &read(updated)), "{pointer}");
    }
}

#[test]
fn missing_and_ambiguous_mirrors_have_no_current_target() {
    let selected = read(record());
    assert!(selected.listed("work", &[read(record())]));
    assert!(!selected.listed("work", &[]));
    assert!(!selected.listed("work", &[read(record()), read(record())]));
    let mut changed = record();
    changed["machine"]["machineId"] = json!("COMPUTER");
    assert!(!selected.listed("work", &[read(record()), read(changed)]));
}

#[test]
fn unknown_states_and_nonidentifiers_cannot_form_a_removal_target() {
    for id in [
        "",
        ".",
        "..",
        "/parent",
        " name",
        "line\nbreak",
        "%2e",
        "\\another",
    ] {
        let mut data = record();
        data["machine"]["machineId"] = json!(id);
        let item = read(data);
        assert!(!item.matches("work", &item));
    }
    let mut data = record();
    data["state"] = json!("future");
    let unknown = read(data);
    assert_eq!(unknown.state, MirrorState::Unknown);
    assert!(!unknown.matches("work", &unknown));
}

#[test]
fn a_failed_mirror_can_still_be_stopped_before_it_has_a_path() {
    let mut data = record();
    data["state"] = json!("failed");
    data["path"] = Value::Null;
    data["lastSyncedAt"] = Value::Null;
    let failed = read(data);
    assert!(failed.matches("work", &failed));
    assert!(failed.copy_path().is_none());
    assert!(failed.question().contains("Development PC"));
    assert_eq!(read(record()).copy_path(), Some("/work/mirrors/project"));
    let mut unsafe_path = record();
    unsafe_path["path"] = json!("/dir\nsecond");
    assert!(read(unsafe_path).copy_path().is_none());
}

#[test]
fn a_temporary_source_scan_does_not_retire_the_reviewed_copy() {
    let selected = read(record());
    let mut scanning = record();
    scanning["pendingChanges"] = json!(true);
    let scan = read(scanning);
    assert!(selected.listed("work", std::slice::from_ref(&scan)));
    assert!(scan.listed("work", std::slice::from_ref(&selected)));
    assert_eq!(selected.check(&scan, false), Check::Rescan);
    assert_eq!(selected.check(&selected, true), Check::Ready);
    assert_eq!(scan.check(&selected, false), Check::Ready);
    assert_eq!(scan.check(&scan, false), Check::Ready);
}

#[test]
fn a_scan_cannot_mask_an_updated_or_still_pending_copy() {
    let selected = read(record());
    let mut current = record();
    current["pendingChanges"] = json!(true);
    assert_eq!(selected.check(&read(current.clone()), true), Check::Changed);
    current["lastSyncedAt"] = json!("2026-10-08T14:35:12.235Z");
    assert_eq!(
        selected.check(&read(current.clone()), false),
        Check::Changed
    );
    current["pendingChanges"] = json!(false);
    assert_eq!(selected.check(&read(current), true), Check::Changed);
}
