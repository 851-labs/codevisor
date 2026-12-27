use super::*;
use crate::{
    ComposerDraft,
    staging::{self, DeviceFile, StagedFile},
};
use anyhow::Result;
use desktop_transcript::ComposerFile;
use gallery::Gallery;
use serde_json::json;
use std::{fs, path::Path};
use tokio::io::AsyncReadExt;
use uuid::Uuid;

const SCOPE: &str = "installation\0chat";

fn store(temp: &tempfile::TempDir, scope: &str) -> FileStore {
    let directory = temp.path().join("attachments");
    FileStore::new(
        scope.into(),
        directory.clone(),
        || Ok(()),
        move |file| file.device(&directory),
    )
}

async fn staged(temp: &tempfile::TempDir, store: &FileStore) -> Result<Upload> {
    let source = temp.path().join("notes.txt");
    fs::write(&source, "saved contents")?;
    let (pending, file) = store.prepare(staging::Source::File(source.clone())).await?;
    pending.keep();
    fs::remove_file(source)?;
    Ok(Upload::Staged {
        scope: SCOPE.into(),
        file,
    })
}

#[tokio::test]
async fn scoped_draft_and_outbox_restore_only_the_saved_copy_until_an_explicit_send() -> Result<()>
{
    let temp = tempfile::tempdir()?;
    let store = store(&temp, SCOPE);
    let saved = staged(&temp, &store).await?;
    let file = saved.staged().unwrap();
    let draft = ComposerDraft::unsent("keep me".into(), false, std::slice::from_ref(file), SCOPE);
    let value = serde_json::to_value(&draft)?;
    assert_eq!(
        value["attachments"],
        json!([{"staged": {
            "scope": SCOPE, "file": {"id": file.id, "name":"notes.txt"}
        }}])
    );
    let draft: ComposerDraft = serde_json::from_value(value.clone())?;
    assert_eq!(draft.staged_files().next(), Some(file));
    let upload: Upload = serde_json::from_value(value["attachments"][0].clone())?;
    for outgoing in [false, true] {
        let chip = upload.restore(Some(&store), outgoing);
        assert!(matches!(
            (&chip.state, outgoing),
            (Transfer::Staged, false) | (Transfer::Failed(_), true)
        ));
        assert!(chip.task.is_none());
        assert!(!chip.needs_file());
        assert!(chip.attachment().is_none());
        let mut stream = chip.open_staged().unwrap().await?;
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).await?;
        assert_eq!(bytes, b"saved contents");
        let Some(desktop_transcript::ComposerFile::Staged(device)) = chip.viewer_file() else {
            panic!("the retained original should open before uploading or retrying");
        };
        assert_eq!(device.bytes(64).await?, b"saved contents");
        assert_eq!(Upload::capture(&chip), saved);
    }
    Ok(())
}

#[tokio::test]
async fn a_foreign_scope_cannot_read_even_a_real_local_copy_or_rewrite_its_owner() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let local = store(&temp, SCOPE);
    let wrong = store(&temp, "another installation\0chat");
    let saved = staged(&temp, &local).await?;
    for binding in [None, Some(&wrong)] {
        for outgoing in [false, true] {
            let mut chip = saved.restore(binding, outgoing);
            assert!(chip.needs_file());
            assert!(chip.open_staged().is_none());
            assert!(chip.viewer_file().is_none());
            assert_eq!(Upload::capture(&chip), saved);
            chip.replace_file(temp.path().join("notes.txt"));
            assert_eq!(Upload::capture(&chip), saved);
            assert!(chip.open_staged().is_none());
        }
    }
    let chip = saved.restore(Some(&local), false);
    assert!(chip.open_staged().unwrap().await.is_ok());
    Ok(())
}

#[test]
fn invalid_staged_references_never_become_local_paths() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let local = store(&temp, SCOPE);
    let id = Uuid::from_u128(42);
    for (scope, id, name) in [
        ("", id, "notes.txt"),
        (SCOPE, Uuid::nil(), "notes.txt"),
        (SCOPE, id, "../notes.txt"),
        (SCOPE, id, r"C:\other\notes.txt"),
    ] {
        let saved = Upload::Staged {
            scope: scope.into(),
            file: StagedFile {
                id,
                name: name.into(),
            },
        };
        let chip = saved.restore(Some(&local), false);
        assert!(chip.needs_file());
        assert!(chip.viewer_file().is_none());
        assert!(chip.open_staged().is_none());
        assert_eq!(Upload::capture(&chip), saved);
    }
    Ok(())
}

async fn queue_chip(store: &FileStore, source: &Path) -> Result<Chip> {
    let mut chip = Chip::pending(Source::Path(source.to_owned()));
    chip.copies = Copies::QueueEdit(Default::default());
    chip.store = Some(store.clone());
    stage_selection(&mut chip).await?;
    Ok(chip)
}

async fn stage_selection(chip: &mut Chip) -> Result<()> {
    let Some(Source::Path(path)) = &chip.source else {
        panic!("Expected a file selection");
    };
    let store = chip.store.as_ref().unwrap();
    chip.task = Some(Task::ready(()));
    let staged = store.prepare(staging::Source::File(path.clone())).await?;
    assert!(chip.finish_staging(Ok(staged)));
    chip.task = Some(Task::ready(()));
    Ok(())
}

fn staged_preview(chip: &Chip) -> DeviceFile {
    let Some(ComposerFile::Staged(device)) = chip.viewer_file() else {
        panic!("Expected the staged original");
    };
    device
}

fn complete_upload(chip: &mut Chip) {
    let receipt = Attachment {
        file_id: "receipt".into(),
        name: chip.name.clone(),
        mime_type: "text/plain".into(),
        size_bytes: 14,
        kind: "file".into(),
    };
    assert!(chip.finish_upload(Ok(receipt)));
}

#[tokio::test]
async fn queue_edit_copies_are_released_on_discard_and_upload_but_remain_available_for_retry()
-> Result<()> {
    let temp = tempfile::tempdir()?;
    let store = store(&temp, SCOPE);
    let earlier = staged(&temp, &store).await?;
    let source = temp.path().join("picked.txt");
    fs::write(&source, "new attachment")?;
    let count = || {
        fs::read_dir(temp.path().join("attachments"))
            .unwrap()
            .count()
    };
    let baseline = count();
    for complete in [false, true] {
        let mut chip = queue_chip(&store, &source).await?;
        assert_eq!(count(), baseline + 1);
        assert!(!chip.finish_upload(Err(anyhow::anyhow!("offline"))));
        assert_eq!(count(), baseline + 1);
        if complete {
            chip.task = Some(Task::ready(()));
            chip.state = Transfer::Uploading;
            complete_upload(&mut chip);
            assert_eq!(count(), baseline);
        }
        drop(chip);
        assert_eq!(count(), baseline);
        assert_eq!(fs::read_to_string(&source)?, "new attachment");
        assert!(
            earlier
                .restore(Some(&store), true)
                .open_staged()
                .unwrap()
                .await
                .is_ok()
        );
    }
    Ok(())
}

#[tokio::test]
async fn queue_edit_gallery_keeps_siblings_and_save_as_alive_through_upload() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let store = store(&temp, SCOPE);
    let root = temp.path().join("attachments");
    let source = temp.path().join("notes.md");
    fs::write(&source, "first")?;
    let mut first = queue_chip(&store, &source).await?;
    assert!(!first.finish_upload(Err(anyhow::anyhow!("offline"))));
    fs::write(&source, "second")?;
    let mut second = queue_chip(&store, &source).await?;
    fs::remove_file(source)?;

    let gallery = Gallery::new([&first, &second].into_iter(), 1).unwrap();
    let another_view = staged_preview(&second);
    let [
        ComposerFile::Staged(sibling),
        ComposerFile::Staged(selected),
    ] = gallery.files.as_slice()
    else {
        panic!("Expected both staged originals");
    };
    assert_eq!(selected.bytes(64).await?, b"second");
    complete_upload(&mut second);
    first.state = Transfer::Uploading;
    first.task = Some(Task::ready(()));
    complete_upload(&mut first);
    assert!(matches!(
        first.viewer_file(),
        Some(ComposerFile::Uploaded(_))
    ));
    drop((first, second));

    assert_eq!(sibling.bytes(64).await?, b"first");
    assert_eq!(selected.bytes(64).await?, b"second");
    let save_as = sibling.clone();
    drop(gallery);
    assert_eq!(another_view.bytes(64).await?, b"second");
    drop(another_view);
    assert_eq!(fs::read_dir(&root)?.count(), 1);
    let saved = save_as.stage(temp.path().to_owned()).await?;
    drop(save_as);
    assert_eq!(fs::read_dir(root)?.count(), 0);
    assert_eq!(fs::read(saved)?, b"first");
    Ok(())
}

#[tokio::test]
async fn queue_edit_replacement_releases_each_copy_with_its_own_preview() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let store = store(&temp, SCOPE);
    let root = temp.path().join("attachments");
    let source = temp.path().join("notes.md");
    fs::write(&source, "original")?;
    let mut chip = queue_chip(&store, &source).await?;
    let original = staged_preview(&chip);
    fs::write(&source, "replacement")?;
    chip.replace_file(source);
    stage_selection(&mut chip).await?;
    let replacement = staged_preview(&chip);
    drop(chip);
    assert_eq!(original.bytes(64).await?, b"original");
    drop(original);
    assert_eq!(fs::read_dir(&root)?.count(), 1);
    assert_eq!(replacement.bytes(64).await?, b"replacement");
    drop(replacement);
    assert_eq!(fs::read_dir(root)?.count(), 0);
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn queue_edit_preview_never_reads_or_deletes_a_replacement_at_the_staged_path() -> Result<()>
{
    let temp = tempfile::tempdir()?;
    let store = store(&temp, SCOPE);
    let source = temp.path().join("notes.md");
    fs::write(&source, "original")?;
    let mut chip = queue_chip(&store, &source).await?;
    let upload = Upload::capture(&chip);
    let staged = upload.staged().unwrap();
    let path = temp
        .path()
        .join("attachments")
        .join(staged.id.to_string())
        .join(&staged.name);
    let viewer = staged_preview(&chip);
    complete_upload(&mut chip);
    assert_eq!(viewer.bytes(64).await?, b"original");
    fs::write(&source, "replacement")?;
    fs::rename(source, &path)?;
    assert!(viewer.bytes(64).await.is_err());
    drop(viewer);
    assert_eq!(fs::read(path)?, b"replacement");
    Ok(())
}

#[tokio::test]
async fn queue_edit_preview_holds_the_store_lease_and_rechecks_the_profile_after_upload()
-> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let directory = root.clone();
    let profile = Arc::new(());
    let active = Arc::downgrade(&profile);
    let verify = move || {
        anyhow::ensure!(active.upgrade().is_some(), "Profile reset");
        Ok(())
    };
    let previews = Arc::new(tokio::sync::RwLock::new(()));
    let lock = previews.clone();
    let store = FileStore::new(SCOPE.into(), root.clone(), verify.clone(), move |file| {
        let lease = lock.clone().try_read_owned().ok()?;
        let verify = verify.clone();
        file.checked_device(&directory, move || {
            let _active = &lease;
            verify()
        })
    });
    let source = temp.path().join("notes.md");
    fs::write(&source, "private")?;
    let mut chip = queue_chip(&store, &source).await?;
    let exclusive = previews.try_write().unwrap();
    assert!(chip.viewer_file().is_none());
    drop(exclusive);
    let viewer = staged_preview(&chip);
    complete_upload(&mut chip);
    assert!(previews.try_write().is_err());
    assert_eq!(viewer.bytes(64).await?, b"private");
    drop(profile);
    assert_eq!(
        viewer.bytes(64).await.unwrap_err().to_string(),
        "Profile reset"
    );
    drop(viewer);
    assert!(previews.try_write().is_ok());
    assert_eq!(fs::read_dir(root)?.count(), 0);
    Ok(())
}

#[tokio::test]
async fn queue_edit_cancellation_revokes_open_previews_even_after_upload() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let store = store(&temp, SCOPE);
    let root = temp.path().join("attachments");
    let source = temp.path().join("notes.md");
    fs::write(&source, "private")?;
    for complete in [false, true] {
        let mut chip = queue_chip(&store, &source).await?;
        let previous = staged_preview(&chip);
        chip.replace_file(source.clone());
        stage_selection(&mut chip).await?;
        let viewer = staged_preview(&chip);
        if complete {
            complete_upload(&mut chip);
        }
        assert_eq!(previous.bytes(64).await?, b"private");
        assert_eq!(viewer.bytes(64).await?, b"private");
        chip.cancel();
        assert_eq!(fs::read_dir(&root)?.count(), 0);
        assert!(previous.bytes(64).await.is_err());
        assert!(viewer.bytes(64).await.is_err());
    }
    Ok(())
}

#[tokio::test]
async fn only_a_successfully_staged_replacement_releases_the_original_reference() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let saved = staged(&temp, &store(&temp, SCOPE)).await?;
    let current = store(&temp, "current");
    let mut chip = saved.restore(Some(&current), true);
    let path = temp.path().join("notes.txt");
    let select = |chip: &mut Chip| {
        chip.replace_file(path.clone());
        chip.task = Some(Task::ready(()));
        staging::Source::File(path.clone())
    };
    let selected = select(&mut chip);
    assert!(chip.copying());
    let missing = current.prepare(selected).await;
    assert!(!chip.finish_staging(missing));
    assert!(!chip.copying());
    assert!(chip.needs_file());
    assert_eq!(Upload::capture(&chip), saved);

    fs::write(&path, "new selection")?;
    let replacement = current.prepare(select(&mut chip)).await;
    assert!(chip.finish_staging(replacement));
    assert!(!chip.copying());
    fs::remove_file(&path)?;
    let restored: Upload = serde_json::from_slice(&serde_json::to_vec(&Upload::capture(&chip))?)?;
    let Upload::Staged { scope, file } = &restored else {
        panic!("The replacement should be stored in the current scope");
    };
    assert_eq!(scope, "current");
    assert_ne!(file.id, saved.staged().unwrap().id);
    let chip = restored.restore(Some(&current), true);
    let mut contents = String::new();
    chip.open_staged()
        .unwrap()
        .await?
        .read_to_string(&mut contents)
        .await?;
    assert_eq!(contents, "new selection");
    Ok(())
}

#[tokio::test]
async fn missing_and_ambiguous_snapshots_require_reselection_but_relay_errors_keep_the_source()
-> Result<()> {
    let temp = tempfile::tempdir()?;
    let local = store(&temp, SCOPE);
    let saved = staged(&temp, &local).await?;
    let mut chip = saved.restore(Some(&local), true);
    chip.state = Transfer::Uploading;
    chip.task = Some(Task::ready(()));
    let reset = std::io::Error::from(std::io::ErrorKind::ConnectionReset);
    assert!(!chip.finish_upload(Err(reset.into())));
    assert!(!chip.needs_file());
    assert!(chip.open_staged().unwrap().await.is_ok());
    assert_eq!(Upload::capture(&chip), saved);

    let file = saved.staged().unwrap();
    let folder = temp.path().join("attachments").join(file.id.to_string());
    let sibling = folder.join("unexpected.txt");
    fs::write(&sibling, "keep me")?;
    for outgoing in [true, false] {
        if !outgoing {
            fs::remove_file(&sibling)?;
            fs::remove_file(folder.join(&file.name))?;
        }
        let mut chip = saved.restore(Some(&local), outgoing);
        let error = chip.open_staged().unwrap().await.unwrap_err();
        chip.fail_upload(error);
        assert!(chip.needs_file());
        assert!(chip.error().unwrap().contains("notes.txt"));
        assert!(chip.open_staged().is_none());
        assert!(chip.viewer_file().is_none());
        assert_eq!(Upload::capture(&chip), saved);
    }
    Ok(())
}

#[test]
fn a_cancelled_upload_cannot_become_sendable_after_a_late_success() {
    let uploading = || {
        let mut chip = Chip::pending(Source::Path("selected.txt".into()));
        chip.task = Some(Task::ready(()));
        chip
    };
    let file = Attachment {
        file_id: "remote".into(),
        name: "selected.txt".into(),
        mime_type: "text/plain".into(),
        size_bytes: 12,
        kind: "file".into(),
    };
    let mut active = uploading();
    let mut cancelled = uploading();
    cancelled.cancel();
    assert!(active.finish_upload(Ok(file.clone())));
    assert_eq!(active.attachment(), Some(&file));
    assert!(!cancelled.finish_upload(Ok(file)));
    assert!(cancelled.attachment().is_none());
    assert!(cancelled.needs_file());
}
