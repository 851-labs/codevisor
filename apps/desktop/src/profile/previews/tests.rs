use super::{
    Directory,
    disk::{self, Stored},
};

#[test]
fn failed_key_removal_retries_without_the_old_messages() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let dir = Directory::for_draft_test(root.path())?;
    assert!(!disk::begin_cleanup(&dir)?);
    disk::provision(&dir)?;
    assert!(matches!(disk::load(&dir)?, Stored::Clearing));
    disk::save(&dir, b"private")?;
    assert!(matches!(disk::load(&dir)?, Stored::Sealed(bytes) if bytes == b"private"));
    assert!(disk::begin_cleanup(&dir)?);
    assert!(matches!(disk::load(&dir)?, Stored::Clearing));
    assert!(disk::begin_cleanup(&dir)?);
    disk::finish_cleanup(&dir)?;
    assert!(!disk::begin_cleanup(&dir)?);
    Ok(())
}

use super::{
    Access, Change, MachineAccess, Owner, PreviewKind, SavedPreview,
    library::{self, Library},
};
use crate::profile::sidebar::Route;
use serde_json::json;
use std::fs;
use uuid::Uuid;

#[test]
fn unrelated_files_are_preserved_before_and_during_reset() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let dir = Directory::for_draft_test(root.path())?;
    let path = root.path().join("chat-previews.v1");
    fs::write(&path, b"Not a preview")?;
    assert!(dir.clone().prepare_reset().is_err());
    assert!(disk::save(&dir, b"replacement").is_err());
    assert!(disk::begin_cleanup(&dir).is_err());
    assert_eq!(fs::read(&path)?, b"Not a preview");
    Ok(())
}

#[test]
fn redirected_files_and_replaced_profiles_are_never_reused() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let profile = root.path().join("app");
    fs::create_dir(&profile)?;
    let dir = Directory::for_draft_test(&profile)?;
    disk::save(&dir, b"one")?;
    let saved = root.path().join("moved");
    fs::rename(&profile, &saved)?;
    fs::create_dir(&profile)?;
    let replacement = Directory::for_draft_test(&profile)?;
    disk::save(&replacement, b"two")?;
    assert!(disk::save(&dir, b"stale").is_err());
    assert!(disk::load(&dir).is_err());
    assert!(disk::begin_cleanup(&dir).is_err());
    assert!(matches!(disk::load(&replacement)?, Stored::Sealed(bytes) if bytes == b"two"));
    #[cfg(unix)]
    {
        let path = profile.join("chat-previews.v1");
        fs::remove_file(&path)?;
        std::os::unix::fs::symlink(saved.join("chat-previews.v1"), &path)?;
        assert!(disk::save(&replacement, b"stale").is_err());
        assert!(disk::load(&replacement).is_err());
        assert!(disk::begin_cleanup(&replacement).is_err());
        let original = Directory::for_draft_test(&saved)?;
        assert!(matches!(disk::load(&original)?, Stored::Sealed(bytes) if bytes == b"one"));
    }
    Ok(())
}

fn machine(installation: &str, route: Route) -> Owner {
    Owner::new(
        &serde_json::from_value(json!({
            "id":"machine", "machineId":installation, "name":"Here","version":"1","platform":"linux"
        }))
        .unwrap(),
        route,
    )
}

fn access(origin: &str, instance: &str, id: u128) -> Access {
    let owner = machine(instance, Route::Direct(origin.into()));
    Access::verified(&owner, Some("machine"), Some(Uuid::from_u128(id)), None).unwrap()
}

fn snapshot(text: &str, count: usize) -> SavedPreview {
    serde_json::from_value(json!({
        "cursor":42, "messages":vec![json!({"user": true,"text":text});count],
    }))
    .unwrap()
}

#[test]
fn matching_session_ids_never_authorize_a_replacement_connection() {
    use PreviewKind::*;
    let origin = "https://one.example";
    let owner = machine("installation", Route::Direct(origin.into()));
    let id = Some(Uuid::from_u128(1));
    assert!(Access::verified(&owner, Some("machine"), None, None).is_none());
    assert!(Access::verified(&owner, None, id, None).is_none());
    assert!(Access::verified(&owner, Some("unrelated"), id, None).is_none());
    assert!(
        Access::verified(
            &machine("", Route::Development),
            Some("machine"),
            None,
            None
        )
        .is_none()
    );
    let first = access(origin, "installation", 1);
    let mut library = Library::default();
    library.save(first.clone(), "same".into(), Chat, snapshot("text", 1), 1);
    for different in [
        access(origin, "other", 1),
        access("https://two.example", "installation", 1),
        access(origin, "installation", 2),
    ] {
        assert!(library.read(&different, "same", Chat, 2).0.is_none());
    }
    assert!(library.read(&first, "same", Chat, 2).0.is_some());
    assert!(library.read(&first, "same", Archive, 2).0.is_none());
    assert!(library.read(&first, "same", Chat, 2).0.is_none());
}

#[test]
fn relay_previews_require_the_same_account_registration_and_verified_key() {
    let owner = |account: &str, device: &str| {
        machine(
            "installation",
            Route::Relay {
                account: account.into(),
                device: device.into(),
            },
        )
    };
    let mut roster = MachineAccess::default();
    let verified =
        |a, d, r: &MachineAccess| Access::verified(&owner(a, d), Some("machine"), None, Some(r));
    assert!(verified("one", "remote", &roster).is_none());
    for device in ["remote", "another"] {
        roster.verified_keys.insert(device.into(), "pin".into());
    }
    let saved = verified("one", "remote", &roster).unwrap();
    assert!(saved != verified("two", "remote", &roster).unwrap());
    assert!(saved != verified("one", "another", &roster).unwrap());
    roster
        .verified_keys
        .insert("remote".into(), "different".into());
    let replacement = verified("one", "remote", &roster).unwrap();
    assert!(Change::Replaced(replacement).removes(&saved, "same"));
    roster.changed_keys.insert("remote".into());
    assert!(verified("one", "remote", &roster).is_none());
}

#[test]
fn relaunch_honors_age_recency_and_serialized_size_including_escape_sequences() -> anyhow::Result<()>
{
    let access = access("https://one.example", "installation", 1);
    let mut book = Library::default();
    for id in 0..64 {
        book.save(
            access.clone(),
            id.to_string(),
            PreviewKind::Chat,
            snapshot("📷", 1),
            3,
        );
    }
    assert!(book.read(&access, "0", PreviewKind::Chat, 4).0.is_some());
    book.save(
        access.clone(),
        "new".into(),
        PreviewKind::Chat,
        snapshot("newest", 1),
        4,
    );
    let mut restored: Library = serde_json::from_slice(&book.encode()?)?;
    assert!(
        restored
            .read(&access, "1", PreviewKind::Chat, 4)
            .0
            .is_none()
    );
    let month = 30 * 24 * 60 * 60;
    assert!(
        restored
            .read(&access, "0", PreviewKind::Chat, 3 + month)
            .0
            .is_some()
    );
    assert!(
        restored
            .read(&access, "new", PreviewKind::Chat, 4 + month)
            .0
            .is_none()
    );
    assert!(
        restored
            .read(&access, "0", PreviewKind::Chat, 3)
            .0
            .is_none()
    );
    let large = snapshot(&"ß\"\"".repeat(2048), 8);
    for id in 0..64 {
        book.save(
            access.clone(),
            id.to_string(),
            PreviewKind::Bot,
            large.clone(),
            5,
        );
    }
    let encoded = book.encode()?;
    assert!((3_900_000..=library::MAX_BYTES).contains(&encoded.len()));
    let mut restored: Library = serde_json::from_slice(&encoded)?;
    assert!(
        restored
            .read(&access, "63", PreviewKind::Bot, 5)
            .0
            .is_some()
    );
    assert!(restored.read(&access, "0", PreviewKind::Bot, 5).0.is_none());
    Ok(())
}

#[test]
fn forget_and_disable_stop_new_reads_and_writes_from_existing_panes() -> anyhow::Result<()> {
    use super::{Command, PreviewStorage, Storage};
    use std::sync::Arc;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let storage = Storage {
        commands: tx,
        status: tokio::sync::watch::channel(Default::default()).1,
        enabled: Arc::new(true.into()),
        grants: Default::default(),
        space: Arc::new(tokio::sync::Semaphore::new(3)),
    };
    let client = desktop_core::Client::new("http://localhost:1875", None)?;
    let id = client.connection_id();
    let origin = "https://one.example";
    let pane = storage.grant(access(origin, "a", 1), id, false);
    assert!(pane.load("chat", PreviewKind::Chat).is_none());
    assert!(storage.committed(origin, Uuid::from_u128(2)).is_none());
    assert!(
        storage
            .committed("https://two.example", Uuid::from_u128(1))
            .is_none()
    );
    assert_eq!(storage.committed(origin, Uuid::from_u128(1)), Some(id));
    assert!(storage.committed(origin, Uuid::from_u128(1)).is_none());
    let save = || pane.save("chat", PreviewKind::Chat, Arc::new(snapshot("visible", 1)));
    save();
    assert!(matches!(rx.try_recv(), Ok(Command::Save(..))));
    storage.set_enabled(false);
    assert!(matches!(rx.try_recv(), Ok(Command::Clear(_))));
    save();
    assert!(pane.load("chat", PreviewKind::Chat).is_none());
    storage.set_enabled(true);
    assert!(matches!(rx.try_recv(), Ok(Command::Enable)));
    assert_eq!(storage.invalidate(&Change::Direct(origin.into())), [id]);
    save();
    assert!(pane.load("chat", PreviewKind::Chat).is_none());
    assert!(rx.try_recv().is_err());
    Ok(())
}

#[test]
fn a_machine_going_offline_keeps_saved_messages_until_its_registration_is_removed_or_replaced() {
    let mut before = MachineAccess::default();
    for id in ["offline", "removed", "rekeyed", "suspended"] {
        before.verified_keys.insert(id.into(), "original".into());
        before.connectable.insert(id.into());
    }
    let mut now = before.clone();
    now.connectable.clear();
    now.verified_keys.remove("removed");
    now.verified_keys.insert("rekeyed".into(), "new".into());
    now.changed_keys.insert("suspended".into());
    let revoked: std::collections::BTreeSet<_> =
        super::revoked_devices(Some(&before), &now).collect();
    assert_eq!(revoked, ["removed", "rekeyed", "suspended"].into());
}
