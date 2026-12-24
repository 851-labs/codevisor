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
