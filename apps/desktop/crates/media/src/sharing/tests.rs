use super::{
    item::{self, Item},
    native,
};
use std::{
    fs,
    io::Write,
    os::unix::fs::{PermissionsExt, symlink},
};
use tempfile::{NamedTempFile, TempDir, TempPath};

fn write(dir: &TempDir) -> TempPath {
    let mut tmp = NamedTempFile::new_in(dir.path()).unwrap();
    tmp.write_all(b"copy").unwrap();
    tmp.into_temp_path()
}

#[test]
fn native_release_removes_only_the_private_copy() {
    let directory = item::private_directory().unwrap();
    let root = directory.path().to_owned();
    assert_eq!(fs::metadata(&root).unwrap().permissions().mode() & 0o077, 0);
    let copy = write(&directory);
    let item = Item::finish(directory, copy, "Team notes α.md").unwrap();
    assert_eq!(item.path, root.join("Team notes α.md"));
    assert_eq!(fs::read(&item.path).unwrap(), b"copy");
    unsafe { native::release(Box::into_raw(Box::new(item)).cast()) };
    assert!(!root.exists());
}

#[test]
fn invalid_names_cannot_redirect_a_copy() {
    for name in [
        "/tmp/file",
        "../sibling",
        "CON",
        "bad\u{202e}fdp.exe",
        r"other\file",
        "..",
    ] {
        let dir = item::private_directory().unwrap();
        let copy = write(&dir);
        let root = dir.path().to_owned();
        assert!(Item::finish(dir, copy, name).is_err());
        assert!(!root.exists());
    }
}

#[test]
fn only_staged_files_from_the_request_are_accepted() {
    let foreign = tempfile::tempdir().unwrap();
    let dir = item::private_directory().unwrap();
    assert!(Item::finish(dir, write(&foreign), "item").is_err());
    let source = foreign.path().join("original");
    fs::write(&source, b"keep").unwrap();
    let dir = item::private_directory().unwrap();
    let alias = dir.path().join("alias");
    symlink(&source, &alias).unwrap();
    let copy = TempPath::try_from_path(alias).unwrap();
    assert!(Item::finish(dir, copy, "item").is_err());
    assert_eq!(fs::read(source).unwrap(), b"keep");
}

#[test]
fn failed_read_leaves_no_temporary_copy_or_path_in_the_message() {
    let mut created = None;
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let error = rt
        .block_on(item::prepare("sample.txt".into(), |dir| {
            created = Some(dir.clone());
            async move { anyhow::bail!("Failure inside {}", dir.display()) }
        }))
        .err()
        .unwrap();
    let dir = created.unwrap();
    assert!(!dir.exists());
    assert!(!error.to_string().contains(&*dir.to_string_lossy()));
}

#[test]
fn oversized_local_files_are_removed_before_presentation() {
    let dir = item::private_directory().unwrap();
    let root = dir.path().to_owned();
    let file = NamedTempFile::new_in(&root).unwrap();
    file.as_file().set_len(item::LIMIT + 1).unwrap();
    assert!(Item::finish(dir, file.into_temp_path(), "sample.txt").is_err());
    assert!(!root.exists());
}

#[test]
fn cancelling_during_preparation_removes_partial_contents() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(item::prepare("transfer".into(), |dir| async move {
            fs::write(dir.join("pending"), b"partial").unwrap();
            tx.send(dir).unwrap();
            std::future::pending().await
        }));
        let root = rx.await.unwrap();
        assert!(root.join("pending").is_file());
        task.abort();
        assert!(task.await.err().unwrap().is_cancelled());
        assert!(!root.exists());
    });
}

#[test]
fn unpresented_shares_release_the_copy_when_the_owner_changes() {
    let dir = item::private_directory().unwrap();
    let root = dir.path().to_owned();
    let copy = write(&dir);
    let item = Item::finish(dir, copy, "Team notes.md").unwrap();
    drop(item);
    assert!(!root.exists());
}
