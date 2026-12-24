use super::*;

fn record(profile: &BrowserProfile) -> PathBuf {
    directory(profile).join(format!("{}.store", profile.key))
}

fn recovered(profile: &BrowserProfile, original: &BrowserProfile) -> PathBuf {
    let mut folders = fs::read_dir(directory(profile))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.is_dir());
    let folder = folders.next().unwrap();
    assert!(folders.next().is_none());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(folder.metadata().unwrap().permissions().mode() & 0o077, 0);
    }
    folder.join(record(original).file_name().unwrap())
}

async fn preflight(profile: &BrowserProfile) -> io::Result<()> {
    let (reply, result) = oneshot::channel();
    run(profile, [Command::PreflightReset(reply)]).await;
    result.await.unwrap()
}

async fn reset_local(
    profile: &BrowserProfile,
    active: Vec<BrowserProfile>,
) -> (Vec<String>, io::Result<()>) {
    let (reply, history) = oneshot::channel();
    let (reset, pending) = request(Operation::Reset(active));
    let mut cleared = Vec::new();
    let respond = pending.finish(async |key: &str| {
        cleared.push(key.to_owned());
        Ok(())
    });
    let commands = [Command::Reset(reply), reset];
    let (_, stores) = futures::join!(run(profile, commands), respond);
    (cleared, stores.and(history.await.unwrap()))
}

#[tokio::test]
async fn moving_then_reopening_clears_every_current_store_and_preserves_the_old_identity() {
    let root = tempfile::tempdir().unwrap();
    let before = root.path().join("before");
    let after = root.path().join("after");
    let old = BrowserProfile::new(&before, "machine");
    register(&old).await;
    let original = fs::read(record(&old)).unwrap();
    fs::write(record(&old).with_extension("json"), b"[]").unwrap();
    fs::rename(&before, &after).unwrap();

    let current = BrowserProfile::new(&after, "machine");
    let closed = BrowserProfile::scoped(
        Some(after.clone()),
        Owner::Origin("https://example.org".into()),
    );
    let legacy = BrowserProfile::new(&after, "legacy");
    register(&current).await;
    register(&closed).await;
    let stale = directory(&current).join(record(&old).file_name().unwrap());
    preflight(&current).await.unwrap();
    assert_eq!(fs::read(&stale).unwrap(), original);
    assert!(stale.with_extension("json").exists());
    assert!(!directory(&current).join("website-data-reset").exists());

    let (cleared, status) = reset_local(&current, vec![current.clone(), legacy.clone()]).await;
    status.unwrap();
    let mut expected = [current.key.clone(), closed.key.clone(), legacy.key];
    expected.sort();
    assert_eq!(cleared, expected);
    assert!(!stale.exists());
    assert!(!stale.with_extension("json").exists());
    let saved = recovered(&current, &old);
    assert_eq!(fs::read(&saved).unwrap(), original);

    let (retry, status) = reset_local(&current, vec![]).await;
    status.unwrap();
    assert!(retry.is_empty());
    assert_eq!(fs::read(saved).unwrap(), original);
}

#[tokio::test]
async fn an_interrupted_reset_can_finish_after_a_move_without_preflight_or_reopening() {
    let root = tempfile::tempdir().unwrap();
    let before = root.path().join("before");
    let after = root.path().join("after");
    let old = BrowserProfile::new(&before, "machine");
    register(&old).await;
    let (attempted, status) = reset_stores(&old, vec![], Some(&old.key)).await;
    assert!(status.is_err());
    assert_eq!(attempted.as_slice(), std::slice::from_ref(&old.key));
    let original = fs::read(record(&old)).unwrap();
    fs::rename(&before, &after).unwrap();

    let moved = BrowserProfile::new(&after, "machine");
    let (cleared, status) = reset_local(&moved, vec![]).await;
    status.unwrap();
    assert!(cleared.is_empty());
    assert_eq!(fs::read(recovered(&moved, &old)).unwrap(), original);

    let (opened, status) = execute(&moved, Operation::Open(moved.clone()), None).await;
    status.unwrap();
    assert_eq!(opened.as_slice(), std::slice::from_ref(&moved.key));
    register(&moved).await;
}

#[tokio::test]
async fn copying_the_entire_profile_including_its_generation_does_not_transfer_ownership() {
    let root = tempfile::tempdir().unwrap();
    let source = BrowserProfile::new(root.path().join("source"), "machine");
    let copy = BrowserProfile::new(root.path().join("copy"), "machine");
    reset_stores(&source, vec![], None).await.1.unwrap();
    let (first, status) = execute(&source, Operation::Open(source.clone()), None).await;
    status.unwrap();
    assert_eq!(first.as_slice(), std::slice::from_ref(&source.key));
    fs::write(record(&source).with_extension("json"), b"[]").unwrap();
    fs::create_dir_all(directory(&copy)).unwrap();
    for entry in fs::read_dir(directory(&source)).unwrap() {
        let entry = entry.unwrap();
        fs::copy(entry.path(), directory(&copy).join(entry.file_name())).unwrap();
    }

    preflight(&copy).await.unwrap();
    let (cleared, status) = reset_local(&copy, vec![]).await;
    status.unwrap();
    assert!(cleared.is_empty());
    assert_eq!(
        fs::read(recovered(&copy, &source)).unwrap(),
        fs::read(record(&source)).unwrap()
    );
    assert!(record(&source).with_extension("json").exists());
    register(&source).await;
    let (remaining, status) = reset_stores(&source, vec![], None).await;
    status.unwrap();
    assert_eq!(remaining, [source.key]);
}

#[tokio::test]
async fn a_foreign_profile_or_substituted_key_cannot_authorize_an_active_or_legacy_clear() {
    let root = tempfile::tempdir().unwrap();
    let local = BrowserProfile::new(root.path(), "machine");
    let foreign = BrowserProfile::new(root.path().join("other"), "machine");
    let mut forged = local.clone();
    forged.key = foreign.key.clone();
    register(&local).await;
    register(&foreign).await;

    let (cleared, status) = reset_local(&local, vec![forged.clone(), foreign.clone()]).await;
    assert!(status.is_err());
    assert_eq!(cleared.as_slice(), std::slice::from_ref(&local.key));
    for invalid in [forged, foreign.clone()] {
        let (attempted, status) = execute(&local, Operation::Open(invalid), None).await;
        assert!(status.is_err());
        assert!(attempted.is_empty());
    }
    assert!(record(&foreign).exists());
}

#[tokio::test]
async fn replacing_store_identities_during_a_clear_blocks_further_clears_and_overwrites() {
    let root = tempfile::tempdir().unwrap();
    let mut profiles = [
        BrowserProfile::new(root.path(), "one"),
        BrowserProfile::new(root.path(), "two"),
    ];
    profiles.sort_by(|left, right| left.key.cmp(&right.key));
    let [first, second] = profiles;
    register(&first).await;
    register(&second).await;
    preflight(&first).await.unwrap();
    let first_bytes = fs::read(record(&first)).unwrap();
    let second_bytes = fs::read(record(&second)).unwrap();

    let (reset, pending) = request(Operation::Reset(vec![]));
    let mut cleared = Vec::new();
    let respond = pending.finish(async |key: &str| {
        cleared.push(key.to_owned());
        fs::write(record(&first), &second_bytes)?;
        fs::write(record(&second), &first_bytes)
    });
    let (_, status) = futures::join!(run(&first, [reset]), respond);
    assert!(status.is_err());
    assert_eq!(cleared.as_slice(), std::slice::from_ref(&first.key));
    assert_eq!(fs::read(record(&first)).unwrap(), second_bytes);

    let (opened, status) = execute(&second, Operation::Open(second.clone()), None).await;
    assert!(status.is_err());
    assert!(opened.is_empty());
    assert_eq!(fs::read(record(&second)).unwrap(), first_bytes);
}

#[tokio::test]
async fn corrupt_records_block_preflight_without_hiding_verified_stores_during_a_pending_reset() {
    let root = tempfile::tempdir().unwrap();
    let local = BrowserProfile::new(root.path(), "machine");
    let damaged = BrowserProfile::new(root.path(), "damaged");
    register(&local).await;
    fs::write(record(&damaged), b"{").unwrap();
    assert_eq!(
        preflight(&local).await.unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
    assert!(record(&local).exists());
    assert!(!directory(&local).join("website-data-reset").exists());

    let (cleared, status) = reset_local(&local, vec![damaged.clone()]).await;
    assert!(status.is_err());
    assert_eq!(cleared.as_slice(), std::slice::from_ref(&local.key));
    assert_eq!(fs::read(record(&damaged)).unwrap(), b"{");
    fs::remove_file(record(&damaged)).unwrap();
    fs::write(directory(&local).join("website-data-reset"), b"invalid").unwrap();
    assert_eq!(
        preflight(&local).await.unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
}

#[cfg(unix)]
#[tokio::test]
async fn symlinked_records_and_profile_roots_cannot_be_quarantined_or_cleared() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let local = BrowserProfile::new(root.path().join("local"), "machine");
    let other = BrowserProfile::new(root.path().join("other"), "machine");
    let alias = BrowserProfile::new(root.path().join("alias"), "machine");
    symlink(other.root.as_ref().unwrap(), alias.root.as_ref().unwrap()).unwrap();
    fs::create_dir(other.root.as_ref().unwrap()).unwrap();
    assert_eq!(
        preflight(&alias).await.unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
    register(&other).await;
    fs::create_dir_all(directory(&local)).unwrap();
    symlink(record(&other), record(&local)).unwrap();
    for profile in [&local, &alias] {
        assert_eq!(
            preflight(profile).await.unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        let (cleared, status) = reset_local(profile, vec![profile.clone()]).await;
        assert!(status.is_err());
        assert!(cleared.is_empty());
    }
    assert!(record(&local).is_symlink());
    assert!(record(&other).is_file());
    assert!(!directory(&other).join("website-data-reset").exists());
}
