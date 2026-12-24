use super::*;
use crate::history::disk::{self, Command, stores::request};
use futures::channel::oneshot;
use std::{fs, path::PathBuf};

fn directory(profile: &BrowserProfile) -> PathBuf {
    profile.root.as_ref().unwrap().join("browser-history")
}

async fn run(profile: &BrowserProfile, commands: impl IntoIterator<Item = Command>) {
    let (tx, rx) = async_channel::unbounded();
    for command in commands {
        tx.try_send(command).unwrap();
    }
    drop(tx);
    disk::run(directory(profile), rx).await;
}

async fn register(profile: &BrowserProfile) {
    let (cleared, status) = execute(profile, Operation::Open(profile.clone()), None).await;
    status.unwrap();
    assert!(cleared.is_empty());
}

async fn execute(
    profile: &BrowserProfile,
    operation: Operation,
    fail: Option<&str>,
) -> (Vec<String>, io::Result<()>) {
    let (command, pending) = request(operation);
    let mut cleared = Vec::new();
    let respond = pending.finish(async |key: &str| {
        cleared.push(key.to_owned());
        if fail == Some(key) {
            return Err(io::Error::other("store busy"));
        }
        Ok(())
    });
    let (_, result) = futures::join!(run(profile, [command]), respond);
    (cleared, result)
}

async fn reset_stores(
    profile: &BrowserProfile,
    active: BTreeSet<String>,
    fail: Option<&str>,
) -> (Vec<String>, io::Result<()>) {
    execute(profile, Operation::Reset(active), fail).await
}

#[tokio::test]
async fn clearing_history_preserves_unopened_stores_for_reset_and_retries_only_failed_removals() {
    let root = tempfile::tempdir().unwrap();
    let first = BrowserProfile::new(root.path(), "../first");
    let second = BrowserProfile::new(root.path(), "second");
    let other = BrowserProfile::new(root.path().join("other"), "../first");
    for profile in [&first, &second, &other] {
        register(profile).await;
    }
    let (tx, done) = oneshot::channel();
    run(&first, [Command::Clear(first.key.clone(), tx)]).await;
    done.await.unwrap().unwrap();

    let active = BTreeSet::from([second.key.clone()]);
    let (cleared, status) = reset_stores(&first, active, Some(&first.key)).await;
    assert!(status.is_err());
    let mut expected = [first.key.clone(), second.key.clone()];
    expected.sort();
    assert_eq!(cleared, expected);

    let (retry, status) = reset_stores(&first, BTreeSet::new(), None).await;
    status.unwrap();
    assert_eq!(retry, [first.key]);
    let (remaining, status) = reset_stores(&other, BTreeSet::new(), None).await;
    status.unwrap();
    assert_eq!(remaining, [other.key]);
}

#[tokio::test]
async fn copied_ownership_and_history_files_cannot_select_a_foreign_store() {
    let root = tempfile::tempdir().unwrap();
    let local = BrowserProfile::new(root.path(), "machine");
    let foreign = BrowserProfile::new(root.path().join("other"), "machine");
    register(&local).await;
    register(&foreign).await;
    let name = format!("{}.store", foreign.key);
    let copied = directory(&local).join(&name);
    fs::copy(directory(&foreign).join(name), &copied).unwrap();
    fs::write(copied.with_extension("json"), b"[]").unwrap();

    let (cleared, status) = reset_stores(&local, BTreeSet::new(), None).await;
    assert!(status.is_err());
    assert_eq!(cleared, [local.key]);
    assert!(copied.exists());
}

#[tokio::test]
async fn a_new_open_cannot_reuse_a_store_until_native_reset_completes() {
    let root = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(root.path(), "server");
    let (reset, pending) = request(Operation::Reset(BTreeSet::from([profile.key.clone()])));
    let (open, registered) = request(Operation::Open(profile.clone()));
    let order = std::cell::RefCell::new(Vec::new());
    let resetting = pending.finish(async |key: &str| {
        assert_eq!(key, profile.key);
        order.borrow_mut().push("reset");
        Ok(())
    });
    let opening = registered.finish(async |key: &str| {
        assert_eq!(key, profile.key);
        order.borrow_mut().push("open");
        Ok(())
    });
    let (_, reset, opened) = futures::join!(run(&profile, [reset, open]), resetting, opening);
    reset.unwrap();
    opened.unwrap();
    assert_eq!(order.into_inner(), ["reset", "open"]);
    register(&profile).await;
}

#[tokio::test]
async fn reset_requires_a_clean_store_before_an_unregistered_legacy_machine_can_reopen() {
    let root = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(root.path(), "legacy");
    let (cleared, status) = reset_stores(&profile, BTreeSet::new(), None).await;
    status.unwrap();
    assert!(cleared.is_empty());

    let open = || Operation::Open(profile.clone());
    let (attempted, status) = execute(&profile, open(), Some(&profile.key)).await;
    assert!(status.is_err());
    assert_eq!(attempted.as_slice(), std::slice::from_ref(&profile.key));
    let (retry, status) = execute(&profile, open(), None).await;
    status.unwrap();
    assert_eq!(retry, attempted);
    register(&profile).await;
}

#[cfg(unix)]
#[tokio::test]
async fn redirected_storage_cannot_discover_or_overwrite_native_ownership() {
    let root = tempfile::tempdir().unwrap();
    let foreign = tempfile::tempdir().unwrap();
    let profile = BrowserProfile::new(root.path(), "machine");
    let other = BrowserProfile::new(foreign.path(), "machine");
    register(&other).await;
    std::os::unix::fs::symlink(directory(&other), directory(&profile)).unwrap();

    let (attempted, status) = execute(&profile, Operation::Open(profile.clone()), None).await;
    assert!(status.is_err());
    assert!(attempted.is_empty());
    let (cleared, status) = reset_stores(&profile, BTreeSet::new(), None).await;
    assert!(status.is_err());
    assert!(cleared.is_empty());
    let (remaining, status) = reset_stores(&other, BTreeSet::new(), None).await;
    status.unwrap();
    assert_eq!(remaining, [other.key]);
}
