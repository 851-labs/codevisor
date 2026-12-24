use super::*;

const PATH: &str = "/repo/file";

#[test]
fn a_reused_root_checks_each_store_and_releases_its_verifier() -> io::Result<()> {
    let dir = tempdir()?;
    let first = InspectorProfile::new(dir.path(), "other")?;
    assert!(InspectorProfile::guarded(dir.path(), "work", || false).is_err());

    let valid = Arc::new(AtomicBool::new(true));
    let held = Arc::downgrade(&valid);
    let profile = InspectorProfile::guarded(dir.path(), "work", {
        let valid = valid.clone();
        move || valid.load(Ordering::Acquire)
    })?;
    let file = profile.draft(PATH);
    file.stage(Some(edit("saved")));
    file.flush()?;
    let saved = fs::read(&file.file)?;

    valid.store(false, Ordering::Release);
    assert!(file.load().is_err());
    assert!(file.relocate(&profile.draft("/repo/new")).is_err());
    file.stage(Some(edit("pending")));
    assert!(file.load().is_err());
    assert!(file.flush().is_err());
    valid.store(true, Ordering::Release);
    assert_eq!(file.load()?.unwrap().text, "pending");
    valid.store(false, Ordering::Release);
    file.stage(None);
    assert!(profile.flush().is_err());
    assert!(profile.reset_local().is_err());
    assert!(InspectorProfile::reset_profile(dir.path()).is_err());
    assert!(InspectorProfile::new(dir.path(), "another").is_err());
    assert_eq!(fs::read(&file.file)?, saved);

    drop(profile);
    drop(valid);
    assert!(file.flush().is_err());
    drop(file);
    assert!(held.upgrade().is_none());
    assert!(first.active());
    let reopened = InspectorProfile::new(dir.path(), "work")?;
    assert_eq!(reopened.draft(PATH).load()?.unwrap().text, "saved");
    Ok(())
}

#[test]
fn retired_files_release_the_profile_even_if_a_delayed_job_holds_them() -> io::Result<()> {
    fn check(retire: impl FnOnce(&InspectorProfile, &Path) -> io::Result<()>) -> io::Result<()> {
        let dir = tempdir()?;
        let valid = Arc::new(AtomicBool::new(true));
        let held = Arc::downgrade(&valid);
        let profile =
            InspectorProfile::guarded(dir.path(), "work", move || valid.load(Ordering::Acquire))?;
        let file = profile.draft(PATH);
        file.stage(Some(edit("pending")));
        retire(&profile, dir.path())?;
        assert!(held.upgrade().is_none());
        assert!(!file.active());
        file.flush()
    }

    check(|profile, _| profile.shutdown())?;
    check(|profile, _| profile.reset_local())?;
    check(|_, path| InspectorProfile::reset_profile(path))
}

#[cfg(unix)]
#[test]
fn a_replacement_folder_cannot_reuse_an_open_root_even_with_a_new_guard() -> io::Result<()> {
    let dir = tempdir()?;
    let path = dir.path().join("profile");
    let other = dir.path().join("other");
    let original = InspectorProfile::new(&path, "work")?;
    let file = original.draft(PATH);
    file.stage(Some(edit("original")));
    original.flush()?;
    let replacement = InspectorProfile::new(&other, "work")?;
    replacement.draft(PATH).stage(Some(edit("replacement")));
    replacement.shutdown()?;
    drop(replacement);

    fs::rename(&path, dir.path().join("moved"))?;
    assert!(file.load().is_err());
    fs::rename(&other, &path)?;
    assert!(InspectorProfile::guarded(&path, "work", || true).is_err());
    assert!(file.load().is_err());
    assert!(file.relocate(&original.draft("/repo/new")).is_err());
    file.stage(Some(edit("late")));
    assert!(original.shutdown().is_err());
    assert!(original.reset_local().is_err());
    assert!(InspectorProfile::reset_profile(&path).is_err());

    drop(original);
    drop(file);
    let fresh = InspectorProfile::new(&path, "work")?;
    assert_eq!(fresh.draft(PATH).load()?.unwrap().text, "replacement");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_swap_during_backup_cannot_publish_or_remove_files_in_the_replacement() -> io::Result<()> {
    let dir = tempdir()?;
    let path = dir.path().join("profile");
    let moved = dir.path().join("moved");
    let replacement = dir.path().join("other");
    let drafts = Path::new("FileDrafts").join(digest("work"));
    let machine = path.join(&drafts);
    fs::create_dir_all(&machine)?;
    fs::create_dir_all(replacement.join(&drafts))?;

    let profile = InspectorProfile::guarded(path.clone(), "work", move || {
        if moved.exists() {
            return false;
        }
        let Some(entry) = fs::read_dir(path.join(&drafts)).unwrap().next() else {
            return true;
        };
        let entry = entry.unwrap();
        if entry.metadata().unwrap().len() == 0 {
            return true;
        }
        let copy = replacement.join(&drafts).join(entry.file_name());
        fs::write(copy, "untouched").unwrap();
        fs::rename(&path, &moved).unwrap();
        fs::rename(&replacement, &path).unwrap();
        false
    })?;
    let file = profile.draft(PATH);
    file.stage(Some(edit("pending")));
    assert!(file.flush().is_err());
    assert!(!file.file.try_exists()?);
    let copy = fs::read_dir(machine)?.next().expect("replacement file")?;
    assert_eq!(fs::read_to_string(copy.path())?, "untouched");
    Ok(())
}

#[test]
fn losing_verification_during_a_move_prevents_source_removal() -> io::Result<()> {
    let dir = tempdir()?;
    let first = InspectorProfile::new(dir.path(), "work")?;
    let source = first.draft(PATH);
    source.stage(Some(edit("saved")));
    source.flush()?;
    let destination = first.draft("/repo/new");
    let target = destination.file.clone();
    let profile = InspectorProfile::guarded(dir.path(), "work", move || !target.exists())?;

    assert!(
        profile
            .draft(PATH)
            .relocate(&profile.draft("/repo/new"))
            .is_err()
    );
    assert_eq!(source.load()?.unwrap().text, "saved");
    assert_eq!(destination.load()?.unwrap().text, "saved");
    Ok(())
}
