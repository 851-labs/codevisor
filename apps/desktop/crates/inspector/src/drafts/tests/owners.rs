use super::*;

const PATH: &str = "/repo/file";
const LEGACY: &str = "server";
const FIRST: &str = "server\0instance\0relay\0account";
const SECOND: &str = "server\0instance\0relay\0other";

fn owner(dir: &Path, key: &str) -> io::Result<InspectorProfile> {
    InspectorProfile::for_owner(dir, key, LEGACY, || true)
}

fn legacy_file(dir: &Path) -> io::Result<DraftFile> {
    let profile = InspectorProfile::new(dir, LEGACY)?;
    let file = profile.draft(PATH);
    file.stage(Some(edit("earlier edits 🌳\r\n")));
    profile.shutdown()?;
    Ok(file)
}

#[test]
fn owners_sharing_a_server_keep_pending_and_saved_edits_separate() -> io::Result<()> {
    let dir = tempdir()?;
    let first = owner(dir.path(), FIRST)?;
    let second = owner(dir.path(), SECOND)?;
    let a = first.draft(PATH);
    let b = second.draft(PATH);
    a.stage(Some(edit("first")));
    assert_eq!(first.clone().draft(PATH).load()?.unwrap().text, "first");
    assert!(b.load()?.is_none());
    first.flush()?;
    assert!(b.load()?.is_none());
    assert!(b.legacy_backup().is_none());
    b.stage(Some(edit("second")));
    assert_eq!(a.load()?.unwrap().text, "first");
    assert_eq!(
        a.relocate(&b).unwrap_err().kind(),
        io::ErrorKind::InvalidInput
    );
    first.shutdown()?;
    second.shutdown()?;

    let first = owner(dir.path(), FIRST)?;
    let second = owner(dir.path(), SECOND)?;
    assert_eq!(first.draft(PATH).load()?.unwrap().text, "first");
    assert_eq!(second.draft(PATH).load()?.unwrap().text, "second");
    let delayed = first.draft(PATH);
    delayed.stage(Some(edit("queued")));
    first.reset_local()?;
    delayed.stage(Some(edit("late")));
    delayed.flush()?;
    assert!(owner(dir.path(), FIRST)?.draft(PATH).load()?.is_none());
    assert_eq!(second.draft(PATH).load()?.unwrap().text, "second");
    Ok(())
}

#[test]
fn a_legacy_key_identical_to_an_owner_is_only_available_as_a_local_copy() -> io::Result<()> {
    let dir = tempdir()?;
    let old = legacy_file(dir.path())?;
    let original = fs::read(&old.file)?;
    let profile = owner(dir.path(), LEGACY)?;
    let file = profile.draft(PATH);
    assert!(file.load()?.is_none());
    assert!(profile.draft("/repo/other").legacy_backup().is_none());
    let backup = file.legacy_backup().unwrap();
    let copy = dir.path().join("recovered.txt");
    backup.save_copy(&copy)?;
    assert_eq!(fs::read_to_string(&copy)?, "earlier edits 🌳\r\n");
    assert!(file.load()?.is_none());

    file.stage(Some(edit("current")));
    profile.flush()?;
    assert!(file.legacy_backup().is_none());
    fs::write(&copy, "keep")?;
    assert_eq!(
        backup.save_copy(&copy).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read_to_string(&copy)?, "keep");
    let destination = profile.draft("/repo/other");
    assert!(backup.save_copy(&destination.file).is_err());
    file.relocate(&destination)?;
    assert_eq!(destination.load()?.unwrap().text, "current");
    assert!(destination.legacy_backup().is_none());
    profile.reset_local()?;
    assert_eq!(fs::read(&old.file)?, original);
    assert!(backup.save_copy(&dir.path().join("late")).is_err());
    Ok(())
}

#[test]
fn only_a_successful_export_of_the_same_backup_suppresses_the_notice_for_this_owner()
-> io::Result<()> {
    let dir = tempdir()?;
    let original = legacy_file(dir.path())?;
    let first = owner(dir.path(), FIRST)?;
    let file = first.draft(PATH);
    let copy = dir.path().join("copy.txt");
    fs::write(&copy, "existing")?;
    assert!(file.legacy_backup().unwrap().save_copy(&copy).is_err());
    let available = file.legacy_backup().unwrap();
    available.save_copy(&dir.path().join("saved.txt"))?;
    first.shutdown()?;
    let first = owner(dir.path(), FIRST)?;
    let file = first.draft(PATH);
    assert!(file.legacy_backup().is_none());
    assert!(
        owner(dir.path(), SECOND)?
            .draft(PATH)
            .legacy_backup()
            .is_some()
    );
    let old = InspectorProfile::new(dir.path(), LEGACY)?;
    old.draft(PATH).stage(Some(edit("newer text")));
    old.shutdown()?;
    assert!(original.file.exists());
    let changed = file.legacy_backup().unwrap();
    let next = dir.path().join("second.txt");
    changed.save_copy(&next)?;
    assert_eq!(fs::read_to_string(next)?, "newer text");
    assert!(file.legacy_backup().is_none());
    Ok(())
}

#[test]
fn recovery_rechecks_the_profile_after_discovery_and_cannot_outlive_reset() -> io::Result<()> {
    let dir = tempdir()?;
    let old = legacy_file(dir.path())?;
    let copy = dir.path().join("copy.txt");
    assert!(owner(dir.path(), " \t").is_err());
    assert!(InspectorProfile::for_owner(dir.path(), FIRST, LEGACY, || false).is_err());
    let valid = Arc::new(AtomicBool::new(true));
    let profile = InspectorProfile::for_owner(dir.path(), FIRST, LEGACY, {
        let valid = valid.clone();
        move || valid.load(Ordering::Acquire)
    })?;
    let file = profile.draft(PATH);
    let backup = file.legacy_backup().unwrap();
    file.stage(Some(edit("current")));
    profile.flush()?;

    valid.store(false, Ordering::Release);
    assert!(file.legacy_backup().is_none());
    assert!(backup.save_copy(&copy).is_err());
    assert!(file.load().is_err());
    assert!(!copy.exists());
    valid.store(true, Ordering::Release);
    assert_eq!(file.load()?.unwrap().text, "current");
    file.stage(Some(edit("queued")));
    InspectorProfile::reset_profile(dir.path())?;
    file.flush()?;
    assert!(!old.file.exists());
    assert!(!file.file.exists());
    legacy_file(dir.path())?;
    assert!(backup.save_copy(&copy).is_err());
    assert!(!copy.exists());
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_redirected_legacy_backup_is_never_exported_or_treated_as_the_current_file() -> io::Result<()> {
    let dir = tempdir()?;
    let old = legacy_file(dir.path())?;
    let profile = owner(dir.path(), FIRST)?;
    let file = profile.draft(PATH);
    let backup = file.legacy_backup().unwrap();
    let directory = old.file.parent().unwrap();
    let moved = dir.path().join("moved");
    fs::rename(directory, &moved)?;
    std::os::unix::fs::symlink(&moved, directory)?;
    let target = dir.path().join("copy.txt");
    assert!(file.legacy_backup().is_none());
    assert!(backup.save_copy(&target).is_err());
    assert!(!target.exists());
    file.stage(Some(edit("current")));
    file.flush()?;
    assert_eq!(file.load()?.unwrap().text, "current");
    Ok(())
}
