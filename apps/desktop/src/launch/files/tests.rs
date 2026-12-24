use super::*;
use anyhow::Result;
use std::fs as disk;
use std::path::{Path, PathBuf};
use uuid::Uuid;

fn restored() -> StagedFile {
    StagedFile {
        id: Uuid::from_u128(1),
        name: "notes.txt".into(),
    }
}

fn seed(root: &Path, file: &StagedFile, contents: &[u8]) -> Result<PathBuf> {
    let parent = root.join(file.id.to_string());
    disk::create_dir_all(&parent)?;
    let path = parent.join(&file.name);
    disk::write(&path, contents)?;
    Ok(path)
}

#[tokio::test]
async fn discard_after_chip_removal_finishes_with_the_originating_store() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let staged = restored();
    let path = seed(&store.attachments, &staged, b"sent")?;
    let other = StagedFile {
        id: Uuid::from_u128(2),
        ..staged.clone()
    };
    let other_path = seed(&store.attachments, &other, b"pending")?;
    discard_staged(&store, vec![staged]);
    drop(store);
    writer.await?;
    assert!(!path.parent().unwrap().exists());
    assert_eq!(disk::read(other_path)?, b"pending");
    Ok(())
}

#[tokio::test]
async fn a_failed_draft_save_keeps_the_attachment_for_recovery() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let staged = restored();
    let path = seed(&store.attachments, &staged, b"original")?;
    disk::create_dir(temp.path().join("drafts.json"))?;
    discard_staged(&store, vec![staged]);
    drop(store);
    writer.await?;
    assert_eq!(disk::read(path)?, b"original");
    Ok(())
}

#[tokio::test]
async fn discarding_a_submission_preserves_all_other_attachment_references() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let mut files = Vec::new();
    let mut paths = Vec::new();
    for id in 1..=4 {
        let staged = StagedFile {
            id: Uuid::from_u128(id),
            ..restored()
        };
        paths.push(seed(&store.attachments, &staged, b"shared")?);
        files.push(staged);
    }
    let draft = |files: Vec<StagedFile>| {
        let mut draft = crate::launch::LaunchDraft::default();
        draft.files = files;
        draft
    };
    let sent = draft(files.clone());
    let id = Uuid::from_u128(100);
    store.save_launcher("host", None, Some(sent.clone()));
    assert!(store.begin_pending("host", "owner", id, &sent));
    let other = draft(vec![files[0].clone()]);
    store.save_launcher("guest", None, Some(other.clone()));
    assert!(store.begin_pending("guest", "guest-owner", id, &other));
    store.save_launcher("host", Some("side"), Some(draft(vec![files[1].clone()])));
    store.save_launcher("host", None, Some(draft(vec![files[2].clone()])));
    store.checkpoint().await?;
    assert!(store.save_pending("host", "owner", id, None));
    discard_staged(&store, files);
    drop(store);
    writer.await?;
    for path in paths.iter().take(3) {
        assert_eq!(disk::read(path)?, b"shared");
    }
    assert!(!paths[3].exists());
    Ok(())
}

#[tokio::test]
async fn opened_siblings_survive_upload_until_the_last_gallery_closes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let staged = restored();
    let path = seed(&store.attachments, &staged, b"pending")?;
    let first = store.preview_file(&staged).unwrap();
    let second = store.preview_file(&staged).unwrap();
    let thumbnail = first.clone();
    {
        let mut remove = std::pin::pin!(store.discard_file(staged));
        assert!(futures_util::poll!(&mut remove).is_pending());
        drop(first);
        drop(second);
        assert!(futures_util::poll!(&mut remove).is_pending());
        assert_eq!(thumbnail.bytes(50).await?, b"pending");
        drop(thumbnail);
        remove.await;
    }
    assert!(!path.exists());
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn closing_a_preview_checks_for_other_drafts_before_removing_anything() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let staged = restored();
    let path = seed(&store.attachments, &staged, b"shared")?;
    let viewer = store.preview_file(&staged).unwrap();
    {
        let mut remove = std::pin::pin!(store.discard_file(staged.clone()));
        assert!(futures_util::poll!(&mut remove).is_pending());
        let mut shared = crate::launch::LaunchDraft::default();
        shared.files.push(staged);
        store.save_launcher("second", Some("other"), Some(shared));
        drop(viewer);
        remove.await;
    }
    assert_eq!(disk::read(path)?, b"shared");
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn profile_reset_revokes_even_an_open_preview_of_an_identical_file_id() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (mut store, writer) = Drafts::load(temp.path())?;
    let staged = restored();
    seed(&store.attachments, &staged, b"before")?;
    let old = store.clone();
    let viewer = store.preview_file(&staged).unwrap();
    assert_eq!(viewer.bytes(50).await?, b"before");
    store.clear()?;
    store.cleared().await?;
    let replacement = seed(&store.attachments, &staged, b"new")?;
    assert!(viewer.bytes(50).await.is_err());
    drop(viewer);
    old.discard_file(staged.clone()).await;
    assert_eq!(disk::read(replacement)?, b"new");
    assert_eq!(
        store.preview_file(&staged).unwrap().bytes(50).await?,
        b"new"
    );
    drop((old, store));
    writer.await?;
    Ok(())
}
