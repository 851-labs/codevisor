use super::{Drafts, LaunchDraft, clear_backups};
use anyhow::Result;
use desktop_chat::ComposerDraft;
use serde_json::json;
use std::{fs, path::Path};
use uuid::Uuid;

const GENERATION: &str = "11111111-1111-4111-8111-111111111111";
const FIRST: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECOND: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CORRUPT: &[u8] = b"{\"host\":\xff";

fn stage(directory: &Path, id: &str, contents: &[u8]) -> Result<()> {
    let folder = directory.join(id);
    fs::create_dir_all(&folder)?;
    fs::write(folder.join("note"), contents)?;
    Ok(())
}

async fn reopen(root: &Path) -> Result<()> {
    let (drafts, writer) = Drafts::load(root)?;
    drop(drafts);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn each_interrupted_step_resumes_the_same_backup_exactly_once() -> Result<()> {
    for (quarantined, moved) in [(false, 0), (false, 1), (false, 2), (true, 2)] {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let live = root.join("attachments");
        let backup = root.join(format!("drafts.{GENERATION}.attachments"));
        let unreadable = root.join(format!("drafts.{GENERATION}.unreadable"));
        let marker = root.join(format!("drafts.{GENERATION}.recovering"));
        let database = root.join("drafts.json");
        fs::write(&marker, b"")?;
        fs::write(if quarantined { &unreadable } else { &database }, CORRUPT)?;
        stage(if moved >= 1 { &backup } else { &live }, FIRST, b"one")?;
        stage(if moved >= 2 { &backup } else { &live }, SECOND, b"two")?;

        reopen(root).await?;
        reopen(root).await?;

        assert_eq!(fs::read(&unreadable)?, CORRUPT);
        assert_eq!(fs::read(backup.join(FIRST).join("note"))?, b"one");
        assert_eq!(fs::read(backup.join(SECOND).join("note"))?, b"two");
        assert!(!marker.exists());
        assert!(!database.exists());
        assert_eq!(fs::read_dir(root)?.count(), 2);
    }
    Ok(())
}

#[tokio::test]
async fn missing_index_without_a_unique_legacy_backup_keeps_an_independent_copy() -> Result<()> {
    for history in [false, true] {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        if history {
            for id in [FIRST, SECOND] {
                fs::write(root.join(format!("drafts.{id}.unreadable")), CORRUPT)?;
            }
        }
        stage(&root.join("attachments"), GENERATION, b"unattributed")?;
        reopen(root).await?;
        fs::write(root.join("drafts.json"), b"{}")?;
        reopen(root).await?;

        let mut copies = Vec::new();
        for entry in fs::read_dir(root)? {
            let path = entry?.path();
            if path.extension().is_some_and(|ext| ext == "attachments") {
                copies.push(path);
            }
        }
        assert_eq!(copies.len(), 1);
        assert!(!copies[0].with_extension("unreadable").exists());
        assert_eq!(
            fs::read(copies[0].join(GENERATION).join("note"))?,
            b"unattributed"
        );
    }
    Ok(())
}

#[tokio::test]
async fn interrupted_legacy_quarantine_survives_new_chat_saves_until_reset() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let backup = root.join(format!("drafts.{GENERATION}.attachments"));
    let unreadable = root.join(format!("drafts.{GENERATION}.unreadable"));
    fs::write(&unreadable, CORRUPT)?;
    stage(&backup, FIRST, b"already moved")?;
    stage(&root.join("attachments"), SECOND, b"remaining")?;

    let (drafts, writer) = Drafts::load(root)?;
    let chat: ComposerDraft = serde_json::from_value(json!({"prompt": "new draft"}))?;
    drafts.save_chat("host", "session", &chat);
    drop(drafts);
    writer.await?;

    let (mut drafts, writer) = Drafts::load(root)?;
    assert_eq!(drafts.chat("host", "session"), Some(chat));
    assert_eq!(fs::read(&unreadable)?, CORRUPT);
    assert_eq!(fs::read(backup.join(FIRST).join("note"))?, b"already moved");
    assert_eq!(fs::read(backup.join(SECOND).join("note"))?, b"remaining");
    drafts.clear()?;
    drafts.cleared().await?;
    clear_backups(root)?;
    clear_backups(root)?;
    drop(drafts);
    writer.await?;
    assert!(!backup.exists());
    assert!(!unreadable.exists());
    assert_eq!(fs::read(root.join("drafts.json"))?, b"{}");
    Ok(())
}

#[tokio::test]
async fn a_conflicting_backup_preserves_both_copies_and_can_be_retried() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let marker = root.join(format!("drafts.{GENERATION}.recovering"));
    let unreadable = root.join(format!("drafts.{GENERATION}.unreadable"));
    let backup = root.join(format!("drafts.{GENERATION}.attachments"));
    let live = root.join("attachments");
    fs::write(&unreadable, CORRUPT)?;
    stage(&backup, FIRST, b"old")?;
    stage(&live, FIRST, b"new")?;

    assert!(Drafts::load(root).is_err());
    assert!(clear_backups(root).is_err());
    assert_eq!(fs::read(&unreadable)?, CORRUPT);
    assert_eq!(fs::read(live.join(FIRST).join("note"))?, b"new");
    assert_eq!(fs::read(backup.join(FIRST).join("note"))?, b"old");
    assert!(marker.is_file());

    fs::rename(backup.join(FIRST), backup.join(SECOND))?;
    reopen(root).await?;
    assert_eq!(fs::read(backup.join(FIRST).join("note"))?, b"new");
    assert_eq!(fs::read(backup.join(SECOND).join("note"))?, b"old");
    assert!(!marker.exists());
    Ok(())
}

#[tokio::test]
async fn a_preexisting_database_backup_cannot_be_overwritten_on_resume() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let database = root.join("drafts.json");
    let marker = root.join(format!("drafts.{GENERATION}.recovering"));
    let unreadable = root.join(format!("drafts.{GENERATION}.unreadable"));
    let live = root.join("attachments");
    fs::write(&database, CORRUPT)?;
    fs::write(&marker, b"")?;
    fs::write(&unreadable, b"older backup")?;
    stage(&live, FIRST, b"keep")?;

    assert!(Drafts::load(root).is_err());
    assert_eq!(fs::read(&database)?, CORRUPT);
    assert_eq!(fs::read(&unreadable)?, b"older backup");
    assert_eq!(fs::read(live.join(FIRST).join("note"))?, b"keep");
    assert!(marker.is_file());
    Ok(())
}

#[tokio::test]
async fn recovery_and_orphan_cleanup_keep_files_until_the_last_pending_reference_is_gone()
-> Result<()> {
    const SHARED: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const OTHER: &str = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let live = root.join("attachments");
    let (drafts, writer) = Drafts::load(root)?;
    for file in [FIRST, SECOND, SHARED, OTHER, GENERATION] {
        stage(&live, file, file.as_bytes())?;
    }
    for (storage, scope, id, files) in [
        ("host", "owner", 1, vec![FIRST, SHARED]),
        ("host", "owner", 2, vec![SECOND]),
        ("host", "replacement", 1, vec![SHARED]),
        ("other", "owner", 1, vec![OTHER]),
    ] {
        let files: Vec<_> = files
            .iter()
            .map(|id| json!({"id": id, "name": "note"}))
            .collect();
        let draft: LaunchDraft = serde_json::from_value(json!({"files": files}))?;
        drafts.save_launcher(storage, None, Some(draft.clone()));
        assert!(drafts.begin_pending(storage, scope, Uuid::from_u128(id), &draft));
    }
    drafts.checkpoint().await?;
    drop(drafts);
    writer.await?;

    fs::write(root.join(format!("drafts.{GENERATION}.recovering")), b"")?;
    let backup = root.join(format!("drafts.{GENERATION}.attachments"));
    let (drafts, writer) = Drafts::load(root)?;
    assert_eq!(
        fs::read(backup.join(GENERATION).join("note"))?,
        GENERATION.as_bytes()
    );
    for file in [FIRST, SECOND, SHARED, OTHER] {
        assert_eq!(fs::read(live.join(file).join("note"))?, file.as_bytes());
    }
    assert!(drafts.save_pending("host", "owner", Uuid::from_u128(1), None));
    drop(drafts);
    writer.await?;

    reopen(root).await?;
    assert!(!live.join(FIRST).exists());
    for file in [SECOND, SHARED, OTHER] {
        assert_eq!(fs::read(live.join(file).join("note"))?, file.as_bytes());
    }
    Ok(())
}

#[tokio::test]
async fn recovery_protects_live_references_and_defers_orphan_cleanup() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let live = root.join("attachments");
    stage(&live, FIRST, b"home")?;
    stage(&live, SECOND, b"pane")?;
    stage(&live, GENERATION, b"orphan")?;
    stage(&live, "other", b"keep")?;
    let nested = live.join("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    stage(&nested, "unrelated", b"keep")?;
    let data = json!({"host": {
        "home": {"files": [{"id": FIRST, "name": "note"}]},
        "panes": {"pane": {"files": [{"id": SECOND, "name": "note"}]}}
    }});
    fs::write(root.join("drafts.json"), serde_json::to_vec(&data)?)?;
    let backup = root.join(format!("drafts.{GENERATION}.attachments"));
    fs::write(root.join(format!("drafts.{GENERATION}.recovering")), b"")?;
    fs::write(
        root.join(format!("drafts.{GENERATION}.unreadable")),
        CORRUPT,
    )?;
    reopen(root).await?;
    assert_eq!(fs::read(backup.join(GENERATION).join("note"))?, b"orphan");
    assert_eq!(fs::read(live.join(FIRST).join("note"))?, b"home");
    assert_eq!(fs::read(live.join(SECOND).join("note"))?, b"pane");

    stage(&live, GENERATION, b"new orphan")?;
    let mixed = backup.join("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    fs::create_dir(&mixed)?;
    fs::write(mixed.join("first"), b"one")?;
    fs::write(mixed.join("second"), b"two")?;
    reopen(root).await?;
    assert_eq!(fs::read(live.join(FIRST).join("note"))?, b"home");
    assert_eq!(fs::read(live.join(SECOND).join("note"))?, b"pane");
    assert!(!live.join(GENERATION).exists());
    assert_eq!(fs::read(live.join("other/note"))?, b"keep");
    assert_eq!(fs::read(nested.join("unrelated/note"))?, b"keep");
    clear_backups(root)?;
    assert_eq!(fs::read(mixed.join("first"))?, b"one");
    assert_eq!(fs::read(mixed.join("second"))?, b"two");
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn replacing_a_profile_ancestor_cannot_redirect_writes_or_cleanup() -> Result<()> {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir()?;
    let parent = temp.path().join("parent");
    let profile = parent.join("profile");
    fs::create_dir_all(&profile)?;
    let (mut drafts, writer) = Drafts::load(&profile)?;
    let external = tempfile::tempdir()?;
    let other = external.path().join("profile");
    stage(&other.join("attachments"), FIRST, b"outside")?;
    let backup = other.join(format!("drafts.{GENERATION}.unreadable"));
    fs::write(&backup, CORRUPT)?;
    fs::rename(&parent, temp.path().join("original"))?;
    symlink(external.path(), &parent)?;

    assert!(drafts.clear().is_err());
    assert!(drafts.cleared().await.is_err());
    drop(drafts);
    writer.await?;
    assert!(Drafts::load(&profile).is_err());
    assert!(clear_backups(&profile).is_err());
    assert_eq!(fs::read(&backup)?, CORRUPT);
    assert_eq!(
        fs::read(other.join("attachments").join(FIRST).join("note"))?,
        b"outside"
    );
    assert!(!other.join("drafts.json").exists());
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn linked_paths_never_redirect_recovery_or_reset() -> Result<()> {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let external = tempfile::tempdir()?;
    let outside = external.path();
    stage(outside, FIRST, b"untouched")?;
    let database = root.join("drafts.json");
    let live = root.join("attachments");
    let backup = root.join(format!("drafts.{GENERATION}.attachments"));
    let marker = root.join(format!("drafts.{GENERATION}.recovering"));
    symlink(outside.join("missing"), &database)?;
    assert!(Drafts::load(root).is_err());
    fs::remove_file(&database)?;

    fs::write(&database, CORRUPT)?;
    symlink(outside, &live)?;
    assert!(Drafts::load(root).is_err());
    fs::remove_file(&live)?;
    stage(&live, SECOND, b"inside")?;
    symlink(outside, &backup)?;
    fs::write(&marker, b"")?;
    assert!(Drafts::load(root).is_err());
    assert_eq!(fs::read(&database)?, CORRUPT);
    assert_eq!(fs::read(live.join(SECOND).join("note"))?, b"inside");
    fs::remove_file(&backup)?;

    symlink(outside, live.join(FIRST))?;
    reopen(root).await?;
    assert!(live.join(FIRST).is_symlink());
    assert_eq!(fs::read(backup.join(SECOND).join("note"))?, b"inside");
    symlink(outside, backup.join(FIRST))?;
    let linked_backup = root.join(format!("drafts.{SECOND}.attachments"));
    symlink(outside, &linked_backup)?;
    clear_backups(root)?;
    assert!(linked_backup.is_symlink());
    assert!(backup.join(FIRST).is_symlink());
    assert_eq!(fs::read(outside.join(FIRST).join("note"))?, b"untouched");
    assert_eq!(fs::read_dir(outside)?.count(), 1);
    Ok(())
}
