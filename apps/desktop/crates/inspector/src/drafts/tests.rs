use super::*;
use crate::document::{Buffer, Issue};
use tempfile::tempdir;

mod guarded;
mod owners;

fn snapshot(text: &str, version: &str) -> Snapshot {
    Snapshot {
        path: "/repo/file".into(),
        content: Some(text.into()),
        version: version.into(),
        size: text.len() as u64,
        writable: true,
        reason: None,
    }
}

fn edit(text: &str) -> Draft {
    Draft {
        text: Rope::from(text),
        base: Arc::new(snapshot("original", "rev1")),
    }
}

#[test]
fn a_rename_moves_the_last_edit_even_before_the_backup_debounce_finishes() {
    let dir = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let old = profile.draft("/repo/file");
    let middle = profile.draft("/repo/first");
    let final_path = profile.draft("/repo/renamed/first");
    old.stage(Some(edit("before")));
    old.flush().unwrap();
    old.stage(Some(edit("latest")));
    old.relocate(&middle).unwrap();
    middle.relocate(&final_path).unwrap();
    old.flush().unwrap();
    profile.shutdown().unwrap();

    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    for path in ["/repo/file", "/repo/first"] {
        assert!(profile.draft(path).load().unwrap().is_none());
    }
    let reopened = profile
        .draft("/repo/renamed/first")
        .load()
        .unwrap()
        .unwrap();
    assert_eq!(reopened.text, "latest");
    assert_eq!(reopened.base.version, "rev1");
}

#[test]
fn a_rename_never_replaces_an_existing_or_pending_destination_draft() {
    let dir = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let old = profile.draft("/repo/file");
    let next = profile.draft("/repo/other");
    old.stage(Some(edit("source")));
    next.stage(Some(edit("destination")));
    for _ in 0..2 {
        assert_eq!(
            old.relocate(&next).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        profile.flush().unwrap();
        assert_eq!(old.load().unwrap().unwrap().text, "source");
        assert_eq!(next.load().unwrap().unwrap().text, "destination");
    }
    profile.reset_local().unwrap();
    old.relocate(&next).unwrap();
    assert!(!next.file.exists());
}

#[test]
fn shutdown_flushes_the_latest_edit_and_recovery_waits_for_the_machine() {
    let dir = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let file = profile.draft("/repo/file");
    file.stage(Some(edit("first")));
    file.flush().unwrap();
    file.stage(Some(edit("🌳\r\n")));
    profile.shutdown().unwrap();
    file.stage(None);
    file.flush().unwrap();

    let next = InspectorProfile::new(dir.path(), "work").unwrap();
    let reopened = next.draft("/repo/file");
    let draft = reopened.load().unwrap().unwrap();
    assert_eq!(draft.text, "🌳\r\n");
    assert_eq!(draft.base.content.as_deref(), Some("original"));
    assert_eq!(draft.base.version, "rev1");
    let mut buffer = Buffer::default();
    buffer.recover(draft.base, &draft.text);
    assert!(!buffer.can_autosave());
    assert!(buffer.begin(&draft.text, false).is_none());
    buffer.receive(
        buffer.version(),
        Err(Issue::Failure("offline".into())),
        &draft.text,
    );
    assert!(buffer.begin(&draft.text, false).is_none());
    assert!(!buffer.receive(
        buffer.version(),
        Ok(Some(snapshot("original", "rev1"))),
        &draft.text
    ));
    assert!(buffer.can_autosave());
    buffer.begin(&draft.text, false).unwrap();
    buffer.finish(Ok(snapshot("🌳\r\n", "rev2")), &draft.text);
    assert!(!buffer.dirty);
    reopened.capture(&buffer, &draft.text);
    next.flush().unwrap();
    assert!(reopened.load().unwrap().is_none());
}

#[test]
fn recovered_edits_stay_local_until_a_newer_machine_version_is_reviewed() {
    let mut buffer = Buffer::default();
    let draft = edit("");
    buffer.recover(draft.base, &draft.text);
    let changed = snapshot("changed elsewhere", "rev2");
    assert!(!buffer.receive(buffer.version(), Ok(Some(changed)), &draft.text));
    assert_eq!(buffer.version().as_deref(), Some("rev1"));
    assert!(buffer.dirty);
    assert!(buffer.begin(&draft.text, false).is_none());
    let mut binary = snapshot("", "rev3");
    binary.writable = false;
    binary.content = None;
    buffer.receive(buffer.version(), Ok(Some(binary)), &draft.text);
    buffer.resolve(true, &draft.text);
    assert!(buffer.dirty);
    assert!(matches!(buffer.issue, Some(Issue::Conflict(_))));
    buffer.resolve(false, &draft.text);
    assert!(!buffer.dirty);
    assert!(!buffer.editable());
    assert_eq!(buffer.version().as_deref(), Some("rev3"));
}

#[test]
fn reset_is_scoped_and_a_late_backup_cannot_recreate_a_wiped_draft() {
    let dir = tempdir().unwrap();
    let other = tempdir().unwrap();
    let machine = "../../work";
    let path = r"C:\work\..\secret.rs";
    let profile = InspectorProfile::new(dir.path(), machine).unwrap();
    let other_machine = InspectorProfile::new(dir.path(), "other").unwrap();
    let other_profile = InspectorProfile::new(other.path(), machine).unwrap();
    let file = profile.draft(path);
    file.stage(Some(edit("local")));
    profile.flush().unwrap();
    assert!(file.file.starts_with(dir.path().canonicalize().unwrap()));
    assert!(!file.file.to_string_lossy().contains("secret.rs"));
    assert!(other_machine.draft(path).load().unwrap().is_none());
    assert!(other_profile.draft(path).load().unwrap().is_none());
    assert!(profile.draft("/repo/file").load().unwrap().is_none());
    other_machine.draft(path).stage(Some(edit("theirs")));
    other_machine.flush().unwrap();

    file.stage(Some(edit("waiting")));
    profile.clone().reset_local().unwrap();
    file.stage(Some(edit("late")));
    file.flush().unwrap();
    let fresh = InspectorProfile::new(dir.path(), machine).unwrap();
    assert!(fresh.draft(path).load().unwrap().is_none());
    assert_eq!(
        other_machine.draft(path).load().unwrap().unwrap().text,
        "theirs"
    );
    assert!(InspectorProfile::new(dir.path(), " ").is_err());
}

#[test]
fn a_failed_backup_remains_recoverable_and_can_be_retried() {
    let dir = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let file = profile.draft("/repo/file");
    let blocked = dir.path().join("FileDrafts");
    fs::write(&blocked, "occupied").unwrap();
    file.stage(Some(edit("unsaved")));
    assert!(file.flush().is_err());
    assert_eq!(file.load().unwrap().unwrap().text, "unsaved");
    fs::remove_file(blocked).unwrap();
    profile.flush().unwrap();
    let reopened = InspectorProfile::new(dir.path(), "work").unwrap();
    assert_eq!(
        reopened.draft("/repo/file").load().unwrap().unwrap().text,
        "unsaved"
    );
}

#[test]
fn corrupt_drafts_are_reported_and_never_treated_as_edits() {
    let dir = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let file = profile.draft("/repo/file");
    fs::create_dir_all(file.file.parent().unwrap()).unwrap();
    fs::write(&file.file, br#"{"text":"partial"}"#).unwrap();
    assert_eq!(
        file.load().err().unwrap().kind(),
        io::ErrorKind::InvalidData
    );
    assert!(file.file.exists());
}

#[test]
fn edits_during_a_save_recover_against_the_acknowledged_revision() {
    let dir = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let file = profile.draft("/repo/file");
    let mut buffer = Buffer::default();
    let submitted = Rope::from("intermediate");
    buffer.receive(None, Ok(Some(snapshot("original", "rev1"))), &Rope::new());
    buffer.changed(&submitted);
    buffer.begin(&submitted, false).unwrap();
    file.capture(&buffer, &submitted);
    let current = Rope::from("typing continued");
    buffer.changed(&current);
    assert!(buffer.finish(Ok(snapshot("intermediate", "rev2")), &current));
    file.capture(&buffer, &current);
    buffer.begin(&current, false).unwrap();
    buffer.finish(Err(Issue::Failure("offline".into())), &current);
    file.capture(&buffer, &current);
    profile.shutdown().unwrap();

    let next = InspectorProfile::new(dir.path(), "work").unwrap();
    let file = next.draft("/repo/file");
    let recovered = file.load().unwrap().unwrap();
    assert_eq!(recovered.base.version, "rev2");
    assert_eq!(recovered.text, "typing continued");
    let mut reopened = Buffer::default();
    reopened.recover(recovered.base, &recovered.text);
    let machine = snapshot("remote edit", "rev3");
    reopened.receive(reopened.version(), Ok(Some(machine)), &recovered.text);
    reopened.resolve(false, &recovered.text);
    file.capture(&reopened, &recovered.text);
    next.flush().unwrap();
    assert!(file.load().unwrap().is_none());
}

#[cfg(unix)]
#[test]
fn reset_and_backup_refuse_a_redirected_drafts_directory() {
    let dir = tempdir().unwrap();
    let external = tempdir().unwrap();
    let profile = InspectorProfile::new(dir.path(), "work").unwrap();
    let file = profile.draft("/repo/file");
    let machine = external.path().join(digest("work"));
    fs::create_dir_all(&machine).unwrap();
    fs::write(machine.join("keep"), "untouched").unwrap();
    std::os::unix::fs::symlink(external.path(), dir.path().join("FileDrafts")).unwrap();
    file.stage(Some(edit("text")));
    assert!(profile.flush().is_err());
    assert!(profile.reset_local().is_err());
    assert!(InspectorProfile::reset_profile(dir.path()).is_err());
    assert_eq!(
        fs::read_to_string(machine.join("keep")).unwrap(),
        "untouched"
    );
}

#[test]
fn profile_reset_removes_offline_and_unreadable_drafts_only_in_the_selected_profile() {
    let dir = tempdir().unwrap();
    let target = dir.path().join("work");
    let sibling = dir.path().join("work-other");
    let path = "/repo/file";
    for machine in ["offline", "forgotten"] {
        let profile = InspectorProfile::new(&target, machine).unwrap();
        profile.draft(path).stage(Some(edit("remove")));
        profile.shutdown().unwrap();
    }
    let other = InspectorProfile::new(&sibling, "offline").unwrap();
    other.draft(path).stage(Some(edit("keep")));
    other.flush().unwrap();
    let drafts = target.join("FileDrafts");
    let recovery = drafts.join("quarantine");
    fs::create_dir(&recovery).unwrap();
    fs::write(recovery.join("unparsed"), [0xff, 0]).unwrap();
    fs::write(drafts.join("legacy.json"), "{").unwrap();
    fs::write(target.join("profile.json"), "unrelated").unwrap();

    InspectorProfile::reset_profile(&target).unwrap();
    InspectorProfile::reset_profile(&target).unwrap();

    assert!(!drafts.try_exists().unwrap());
    assert_eq!(
        fs::read_to_string(target.join("profile.json")).unwrap(),
        "unrelated"
    );
    assert_eq!(other.draft(path).load().unwrap().unwrap().text, "keep");
    other.draft(path).stage(Some(edit("still active")));
    other.flush().unwrap();
    assert_eq!(
        other.draft(path).load().unwrap().unwrap().text,
        "still active"
    );
}

#[test]
fn profile_reset_retires_queued_file_writes_and_deletes_even_after_desks_drop() {
    let dir = tempdir().unwrap();
    let target = dir.path().join("new");
    let path = "/repo/file";
    let old = InspectorProfile::new(&target, "work").unwrap();
    let deletion = old.draft(path);
    deletion.stage(None);
    let delayed = InspectorProfile::new(&target, "work").unwrap().draft(path);
    delayed.stage(Some(edit("waiting")));
    let offline = InspectorProfile::new(&target, "offline")
        .unwrap()
        .draft(path);
    offline.stage(Some(edit("unsaved")));

    InspectorProfile::reset_profile(&target).unwrap();
    offline.flush().unwrap();
    assert!(!target.try_exists().unwrap());
    assert!(!old.active());

    let fresh = InspectorProfile::new(&target, "work").unwrap();
    let file = fresh.draft(path);
    file.stage(Some(edit("fresh")));
    fresh.flush().unwrap();
    deletion.flush().unwrap();
    delayed.flush().unwrap();
    delayed.stage(Some(edit("late")));
    delayed.flush().unwrap();
    old.shutdown().unwrap();
    old.reset_local().unwrap();
    assert!(delayed.load().unwrap().is_none());
    assert_eq!(file.load().unwrap().unwrap().text, "fresh");
}

#[test]
fn profile_reset_rejects_invalid_paths_and_reports_storage_errors() {
    let dir = tempdir().unwrap();
    let traversal = dir.path().join("child/../other");
    assert_eq!(
        InspectorProfile::reset_profile(traversal)
            .unwrap_err()
            .kind(),
        io::ErrorKind::InvalidInput
    );
    let blocked = dir.path().join("FileDrafts");
    fs::write(&blocked, "occupied").unwrap();
    let file = InspectorProfile::new(dir.path(), "work")
        .unwrap()
        .draft("/repo/file");
    file.stage(Some(edit("failed")));
    assert!(file.flush().is_err());
    assert!(InspectorProfile::reset_profile(dir.path()).is_err());
    assert_eq!(fs::read_to_string(&blocked).unwrap(), "occupied");
    fs::remove_file(blocked).unwrap();
    file.flush().unwrap();
    assert!(!file.file.try_exists().unwrap());
}

#[cfg(unix)]
#[test]
fn profile_reset_never_traverses_links_to_another_profile() {
    use std::os::unix::fs::symlink;
    let dir = tempdir().unwrap();
    let external = tempdir().unwrap();
    let keep = external.path().join("FileDrafts");
    fs::create_dir(&keep).unwrap();
    fs::write(keep.join("edit"), "keep").unwrap();
    let link = dir.path().join("linked-profile");
    symlink(external.path(), &link).unwrap();
    assert!(InspectorProfile::reset_profile(&link).is_err());
    assert!(InspectorProfile::reset_profile(link.join(".")).is_err());
    let nested = external.path().join("other/FileDrafts");
    fs::create_dir_all(&nested).unwrap();
    fs::write(nested.join("edit"), "keep").unwrap();
    assert!(InspectorProfile::reset_profile(link.join("other")).is_err());
    assert_eq!(fs::read_to_string(nested.join("edit")).unwrap(), "keep");

    let drafts = dir.path().join("FileDrafts");
    fs::create_dir(&drafts).unwrap();
    symlink(&keep, drafts.join("machine")).unwrap();
    InspectorProfile::reset_profile(dir.path()).unwrap();
    assert!(!drafts.try_exists().unwrap());
    assert_eq!(fs::read_to_string(keep.join("edit")).unwrap(), "keep");
}
