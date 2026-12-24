use super::*;
use gpui::ImageFormat;
use std::fs as disk;
use tokio::io::AsyncReadExt;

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
async fn markup_is_a_separate_staged_attachment_even_when_names_match() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let original = temp.path().join("Notes page 2 annotated.png");
    disk::write(&original, b"source")?;
    let image = Arc::new(Image::from_bytes(ImageFormat::Png, b"marked".to_vec()));
    let files = stage(
        root.clone(),
        vec![
            Source::File(original.clone()),
            Source::Annotation("Notes page 2 annotated.png".into(), image.clone()),
        ],
    )
    .await?;
    assert_eq!(files[0].name, files[1].name);
    assert_ne!(files[0].id, files[1].id);
    assert_eq!(
        files[1].device(&root).unwrap().bytes(100).await?,
        image.bytes
    );
    files[1].discard(&root);
    assert_eq!(files[0].device(&root).unwrap().bytes(100).await?, b"source");
    assert_eq!(disk::read(original)?, b"source");
    assert!(
        stage(
            root,
            vec![Source::Annotation("../escaped.png".into(), image)]
        )
        .await
        .is_err()
    );
    assert!(!temp.path().join("escaped.png").exists());
    Ok(())
}

#[tokio::test]
async fn mixed_pastes_keep_the_image_format_and_preview_the_staged_snapshot() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let path = temp.path().join("note.txt");
    fs::write(&path, "draft note").await?;
    let image = Image::from_bytes(ImageFormat::Svg, br#"<svg width="1" height="1"/>"#.to_vec());
    let files = stage(
        root.clone(),
        vec![Source::Image(image.clone()), Source::File(path.clone())],
    )
    .await?;
    fs::remove_file(path).await?;
    assert_eq!(files[0].name, "Pasted Image.svg");
    let original = files[0].device(&root).unwrap();
    assert_eq!(original.staged_name(), Some("Pasted Image.svg"));
    assert_eq!(original.bytes(1024).await?, image.bytes);
    assert!(matches!(
        files[0].preview(&root).await?,
        Preview::Picture(_)
    ));
    assert_eq!(
        files[1].device(&root).unwrap().bytes(40).await?,
        b"draft note"
    );
    Ok(())
}

#[tokio::test]
async fn staging_survives_source_changes_and_rejects_escaping_names() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("notes.txt");
    fs::write(&source, "before").await?;
    let root = temp.path().join("attachments");
    let mut file = stage(root.clone(), vec![source.clone()]).await?.remove(0);
    fs::write(&source, "after").await?;
    assert_eq!(fs::read_to_string(file.path(&root).await?).await?, "before");
    let path = file.path(&root).await?;
    for invalid in [
        "../../notes.txt",
        "..\\notes.txt",
        "/tmp/notes.txt",
        "..",
        ".",
        "",
        "AUX.txt",
        "C:notes.txt",
        "note.txt:stream",
        "notes.txt.",
        "notes.txt ",
        "notes\n.txt",
        "note\u{202e}txt.exe",
        "notes\0.txt",
    ] {
        file.name = invalid.into();
        assert!(file.device(&root).is_none(), "{invalid:?}");
        assert_eq!(
            file.open_for_upload(&root).await.unwrap_err().to_string(),
            "Invalid attachment name.",
            "{invalid:?}"
        );
        file.discard(&root);
        assert_eq!(disk::read(&path)?, b"before");
    }
    Ok(())
}

#[tokio::test]
async fn concurrent_batches_own_separate_snapshots_and_only_accepted_files_survive() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let path = temp.path().join("same.txt");
    disk::write(&path, b"shared source")?;
    let (kept, cancelled) = tokio::try_join!(
        stage(root.clone(), vec![path.clone()]),
        prepare(root.clone(), vec![Source::File(path.clone())])
    )?;
    let kept_path = kept[0].path(&root).await?;
    let cancelled_path = cancelled.files()?[0].path(&root).await?;
    assert_ne!(kept_path, cancelled_path);
    drop(cancelled);
    assert!(!cancelled_path.parent().unwrap().exists());

    assert!(
        stage(root.clone(), vec![path.clone(), temp.path().join("absent")])
            .await
            .is_err()
    );
    assert_eq!(disk::read_dir(&root)?.count(), 1);
    assert_eq!(disk::read(&kept_path)?, b"shared source");
    kept[0].discard(&root);
    assert!(!kept_path.parent().unwrap().exists());
    assert_eq!(disk::read(path)?, b"shared source");
    Ok(())
}

#[tokio::test]
async fn cancellation_removes_the_created_file_but_no_unexpected_sibling() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let source = temp.path().join("notes.txt");
    disk::write(&source, b"temporary")?;
    let batch = prepare(root.clone(), vec![Source::File(source)]).await?;
    let staged = batch.files()?[0].path(&root).await?;
    let sibling = staged.with_file_name("keep.txt");
    disk::write(&sibling, b"unexpected")?;
    assert!(batch.files().is_err());
    drop(batch);
    assert!(!staged.exists());
    assert_eq!(disk::read(sibling)?, b"unexpected");
    Ok(())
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
async fn an_ambiguous_restored_folder_cannot_supply_bytes_or_lose_unexpected_contents() -> Result<()>
{
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let file = restored();
    let path = seed(&root, &file, b"owned")?;
    let folder = path.parent().unwrap();
    let unexpected = folder.join("other.txt");
    let nested = folder.join("subfolder");
    disk::write(&unexpected, b"unrelated")?;
    disk::create_dir(&nested)?;
    disk::write(nested.join("keep"), b"also unrelated")?;
    assert!(file.preview(&root).await.is_err());
    assert!(file.open_for_upload(&root).await.is_err());
    file.discard(&root);
    assert_eq!(disk::read(&unexpected)?, b"unrelated");
    assert_eq!(disk::read(nested.join("keep"))?, b"also unrelated");

    disk::remove_file(&path)?;
    file.discard(&root);
    assert_eq!(disk::read(&unexpected)?, b"unrelated");
    assert_eq!(disk::read(nested.join("keep"))?, b"also unrelated");
    Ok(())
}

#[tokio::test]
async fn a_missing_or_traversing_profile_never_creates_attachment_directories() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("source");
    disk::write(&source, b"note")?;
    let missing = temp.path().join("missing");
    let existing = temp.path().join("existing");
    disk::create_dir(&existing)?;
    for path in [
        missing.join("attachments"),
        existing.join("..").join("attachments"),
        existing.join("unrelated"),
    ] {
        assert!(stage(path, vec![source.clone()]).await.is_err());
    }
    assert!(!missing.exists());
    assert!(!temp.path().join("attachments").exists());
    assert_eq!(disk::read_dir(existing)?.count(), 0);
    Ok(())
}

#[tokio::test]
async fn a_directory_in_place_of_the_leaf_is_never_recursively_removed() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let file = restored();
    let nested = root.join(file.id.to_string()).join(&file.name);
    disk::create_dir_all(&nested)?;
    disk::write(nested.join("keep"), b"unexpected")?;
    assert!(file.open_for_upload(&root).await.is_err());
    file.discard(&root);
    assert_eq!(disk::read(nested.join("keep"))?, b"unexpected");
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn no_redirect_in_the_profile_or_attachment_chain_can_be_read_written_or_discarded()
-> Result<()> {
    use std::os::unix::fs::symlink;

    let file = restored();
    for level in 0..5 {
        let temp = tempfile::tempdir()?;
        let ancestor = temp.path().join("parent");
        let profile = ancestor.join("profile");
        let root = profile.join("attachments");
        let folder = root.join(file.id.to_string());
        let path = seed(&root, &file, b"other profile")?;
        let target = [&ancestor, &profile, &root, &folder, &path][level];
        let other = temp.path().join("other");
        disk::rename(target, &other)?;
        symlink(&other, target)?;

        assert!(file.open_for_upload(&root).await.is_err(), "level {level}");
        assert!(file.preview(&root).await.is_err(), "level {level}");
        assert!(
            file.device(&root).unwrap().bytes(128).await.is_err(),
            "level {level}"
        );
        if level <= 2 {
            let source = temp.path().join("source.txt");
            disk::write(&source, b"private")?;
            assert!(stage(root.clone(), vec![source]).await.is_err());
            assert!(
                stage(root.clone(), vec![Source::Image(Image::empty())])
                    .await
                    .is_err()
            );
        }
        file.discard(&root);
        assert!(target.is_symlink());
        assert_eq!(disk::read(&path)?, b"other profile");
        assert_eq!(disk::read_dir(&root)?.count(), 1);
    }
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn linked_sources_and_nonportable_source_names_never_become_chips() -> Result<()> {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let folder = temp.path().join("original");
    let link = temp.path().join("linked");
    disk::create_dir(&folder)?;
    let file = folder.join("source");
    disk::write(&file, b"private")?;
    symlink(&folder, &link)?;
    let indirect = temp.path().join("indirect");
    symlink(&file, &indirect)?;
    for path in [link.join("source"), indirect] {
        assert!(stage(root.clone(), vec![path]).await.is_err());
    }
    for name in [
        "file:stream",
        "NUL.log",
        "a\\b",
        "name.",
        "hide\u{202e}txt.exe",
    ] {
        let path = folder.join(name);
        disk::write(&path, b"private")?;
        assert!(stage(root.clone(), vec![path]).await.is_err(), "{name:?}");
    }
    assert_eq!(disk::read_dir(root)?.count(), 0);
    assert_eq!(disk::read(file)?, b"private");
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn an_open_upload_keeps_its_original_bytes_and_retries_recheck_the_tree() -> Result<()> {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let file = restored();
    let original = seed(&root, &file, b"original")?;
    let mut upload = file.open_for_upload(&root).await?;
    disk::rename(&root, temp.path().join("moved"))?;
    let other = temp.path().join("other/attachments");
    let other_path = seed(&other, &file, b"private")?;
    symlink(&other, &root)?;
    let mut bytes = Vec::new();
    upload.read_to_end(&mut bytes).await?;
    assert_eq!(bytes, b"original");
    assert!(file.open_for_upload(&root).await.is_err());
    file.discard(&root);
    assert_eq!(disk::read(other_path)?, b"private");
    assert_eq!(disk::read(original)?, b"private");
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn stale_stage_results_never_clean_up_replacement_directories_or_files() -> Result<()> {
    for level in 0..4 {
        let temp = tempfile::tempdir()?;
        let profile = temp.path().join("profile");
        let root = profile.join("attachments");
        let source = temp.path().join("source");
        disk::create_dir(&profile)?;
        disk::write(&source, b"original")?;
        let pending = prepare(root.clone(), vec![Source::File(source)]).await?;
        let file = pending.files()?.remove(0);
        let path = file.path(&root).await?;
        let folder = root.join(file.id.to_string());
        let replaced = [&profile, &root, &folder, &path][level];
        disk::rename(replaced, temp.path().join("moved"))?;
        let replacement = seed(&root, &file, b"other profile")?;
        assert!(pending.files().is_err(), "level {level}");
        drop(pending);
        assert_eq!(disk::read(replacement)?, b"other profile");
    }
    Ok(())
}

#[tokio::test]
async fn a_hard_link_to_an_unrelated_file_is_never_an_owned_snapshot() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("attachments");
    let file = restored();
    let other = temp.path().join("unrelated");
    disk::write(&other, b"private")?;
    let folder = root.join(file.id.to_string());
    disk::create_dir_all(&folder)?;
    let link = folder.join(&file.name);
    disk::hard_link(&other, &link)?;
    assert!(file.open_for_upload(&root).await.is_err());
    file.discard(&root);
    assert_eq!(disk::read(link)?, b"private");
    assert_eq!(disk::read(other)?, b"private");
    Ok(())
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn the_system_tmp_alias_and_its_private_path_share_a_checked_snapshot() -> Result<()> {
    let temp = tempfile::tempdir_in("/tmp")?;
    let alias = temp.path().join("attachments");
    let actual = desktop_core::profile_path::profile_directory(temp.path())?.join("attachments");
    let source = temp.path().join("résumé.txt");
    disk::write(&source, b"portable")?;
    let staged = stage(alias.clone(), vec![source]).await?.remove(0);
    assert_eq!(staged.path(&alias).await?, staged.path(&actual).await?);
    assert_eq!(staged.device(&alias).unwrap().bytes(16).await?, b"portable");
    staged.discard(&alias);
    assert_eq!(disk::read_dir(actual)?.count(), 0);
    Ok(())
}
