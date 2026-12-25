use super::*;
use desktop_core::Client;
use std::{fs, io::Write, sync::Arc};

fn source(name: &str, folder: bool) -> (Arc<Client>, WorkspaceFile) {
    let client = Client::new("http://127.0.0.1:9", None).unwrap();
    client.bind_local(&serde_json::from_value(serde_json::json!({
        "id":"source","name":"Desktop","platform":"darwin","version":"1","machineId":"instance"
    })).unwrap()).unwrap();
    let owner = Arc::new(client);
    let file = WorkspaceFile::new(&owner, &format!("/repo/{name}"), name, folder).unwrap();
    (owner, file)
}

fn staged(root: &Path, name: &str, folder: bool) -> Staged {
    let (stage, mut file) = Staged::create(root, name, folder).unwrap();
    if folder {
        fs::create_dir(&stage.path).unwrap();
        fs::write(stage.path.join("Note.txt"), b"new").unwrap();
    } else {
        file.write_all(b"new").unwrap();
    }
    stage
}

#[test]
fn repeated_downloads_number_dotted_folders_and_files_without_replacing_either() {
    for (folder, expected) in [(true, "team.docs 2"), (false, "team 2.docs")] {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let (_owner, file) = source("team.docs", folder);
        let item = staged(root, file.name(), folder);
        let old = root.join("team.docs");
        if folder {
            fs::create_dir(&old).unwrap();
        } else {
            fs::write(&old, b"original").unwrap();
        }
        let path = item.place(&file).unwrap();
        assert_eq!(path, root.join(expected));
        if folder {
            assert_eq!(fs::read_dir(&old).unwrap().count(), 0);
            assert_eq!(fs::read(path.join("Note.txt")).unwrap(), b"new");
        } else {
            assert_eq!(fs::read(&old).unwrap(), b"original");
            assert_eq!(fs::read(path).unwrap(), b"new");
        }
        assert_eq!(fs::read_dir(root).unwrap().count(), 2);
    }
}

#[test]
fn files_and_folders_never_displace_one_another() {
    let root = tempfile::tempdir().unwrap();
    for folder in [true, false] {
        let name = if folder { "a" } else { "b" };
        let (_owner, file) = source(name, folder);
        let old = root.path().join(name);
        if folder {
            fs::write(&old, b"keep").unwrap()
        } else {
            fs::create_dir(&old).unwrap()
        }
        let new = staged(root.path(), name, folder).place(&file).unwrap();
        assert_eq!(new, root.path().join(format!("{name} 2")));
        assert_eq!(old.is_dir(), !folder);
        assert_eq!(new.is_dir(), folder);
    }
}

#[test]
fn losing_the_source_discards_the_private_staging_directory() {
    let root = tempfile::tempdir().unwrap();
    for folder in [true, false] {
        let (owner, file) = source("file", folder);
        let item = staged(root.path(), file.name(), folder);
        drop(owner);
        assert!(item.place(&file).is_err());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
    }
}

#[test]
fn a_missing_download_folder_reports_recovery_without_a_random_staging_path() {
    let root = tempfile::tempdir().unwrap();
    let missing = root.path().join("missing");
    let error = Staged::create(&missing, "report", false).err().unwrap();
    let message = error.to_string();
    assert!(message.contains("save location"));
    assert!(!message.contains(".codevisor-download-"));
    assert!(!missing.exists());
}

#[test]
fn one_failure_reports_the_cause_and_a_batch_also_identifies_the_stalled_item() {
    let root = tempfile::tempdir().unwrap();
    let (owner, file) = source("test.txt", false);
    drop(owner);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let single = runtime
        .block_on(download_into(vec![file.clone()], root.path()))
        .unwrap_err();
    assert_eq!(single.to_string(), "The source is no longer available.");
    let multiple = runtime
        .block_on(download_into(vec![file.clone(), file], root.path()))
        .unwrap_err();
    assert!(
        multiple
            .to_string()
            .contains("0 of 2 items. Couldn’t save “test.txt”")
    );
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
}

#[test]
fn refuse_nonportable_names_before_creating_anything() {
    let root = tempfile::tempdir().unwrap();
    for name in [
        ".",
        "..",
        "../escape",
        "folder/note",
        "CON",
        r"\share",
        "\u{202e}pdf.exe",
    ] {
        assert!(Staged::create(root.path(), name, false).is_err());
    }
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn skip_a_broken_link_at_the_chosen_name() {
    let root = tempfile::tempdir().unwrap();
    let (_owner, file) = source("team", true);
    let link = root.path().join("team");
    std::os::unix::fs::symlink("missing", &link).unwrap();
    let new = staged(root.path(), file.name(), true).place(&file).unwrap();
    assert!(link.is_symlink());
    assert_eq!(new, root.path().join("team 2"));
}

#[test]
fn a_concurrent_download_cannot_overwrite_another_copy() {
    let root = tempfile::tempdir().unwrap();
    let (_owner, file) = source("Team α", true);
    let copies: Vec<_> = (0..4)
        .map(|_| staged(root.path(), file.name(), true))
        .collect();
    let mut paths = std::thread::scope(|scope| {
        copies
            .into_iter()
            .map(|copy| scope.spawn(|| copy.place(&file).unwrap()))
            .collect::<Vec<_>>()
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    });
    paths.sort();
    paths.dedup();
    assert_eq!(paths.len(), 4);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 4);
}
