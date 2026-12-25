use super::promise::{Promise, destination, publish};
use super::{release, write};
use anyhow::{Result, ensure};
use desktop_core::{Client, WorkspaceFile};
use std::{
    ffi::CString,
    fs,
    os::unix::{ffi::OsStrExt, fs::symlink},
    path::Path,
    sync::Arc,
};

#[test]
fn a_receiver_cannot_replace_an_existing_file_or_use_a_broken_link() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("notes.txt");
    assert_eq!(destination(&target).unwrap(), directory.path());
    fs::write(&target, "keep").unwrap();
    assert!(destination(&target).is_err());
    assert!(destination(Path::new("notes.txt")).is_err());
    assert!(destination(&directory.path().join("../other")).is_err());
    assert!(destination(&directory.path().join("notes\u{202e}p.txt")).is_err());
    let link = directory.path().join("alias");
    symlink(directory.path().join("missing"), &link).unwrap();
    assert!(destination(&link).is_err());
}

#[test]
fn an_item_created_during_the_transfer_wins_even_for_a_folder() {
    for folder in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let staged = directory.path().join("source");
        let target = directory.path().join("final");
        destination(&target).unwrap();
        if folder {
            fs::create_dir(&staged).unwrap();
            fs::write(staged.join("item"), "new").unwrap();
            fs::create_dir(&target).unwrap();
        } else {
            fs::write(&staged, "new").unwrap();
            fs::write(&target, "saved").unwrap();
        }
        assert!(publish(&staged, &target).is_err());
        if folder {
            assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        } else {
            assert_eq!(fs::read(&target).unwrap(), b"saved");
        }
        let renamed = directory.path().join("final 2");
        publish(&staged, &renamed).unwrap();
        assert!(!staged.exists());
        let file = if folder {
            renamed.join("item")
        } else {
            renamed
        };
        assert_eq!(fs::read(file).unwrap(), b"new");
    }
}

#[test]
fn a_cancelled_drag_releases_the_offer_without_reading_or_writing_a_file() {
    let client = Client::new("http://127.0.0.1:9", None).unwrap();
    let machine = serde_json::from_value(serde_json::json!({
        "id":"machine","name":"Mac","platform":"darwin","version":"1","machineId":"local"
    }))
    .unwrap();
    client.bind_local(&machine).unwrap();
    let owner = Arc::new(client);
    let source = WorkspaceFile::new(&owner, "/team/sample", "sample", false).unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let promise = Box::new(Promise::new(source, runtime.handle().clone()));
    assert_eq!(Arc::weak_count(&owner), 1);
    unsafe { release(Box::into_raw(promise).cast()) };
    assert_eq!(Arc::weak_count(&owner), 0);
}

#[test]
#[ignore = "requires the worktree development server and macOS"]
fn file_promises_copy_files_and_folders_from_the_development_server() -> Result<()> {
    let port_file = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../tmp/.codevisor/data/server-port.json");
    let record: serde_json::Value = serde_json::from_slice(&fs::read(port_file)?)?;
    let port = record["port"]
        .as_u64()
        .ok_or_else(|| anyhow::anyhow!("Missing port"))?;
    let client = Arc::new(Client::new(&format!("http://127.0.0.1:{port}"), None)?);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()?;
    runtime.block_on(client.identify(None))?;
    runtime.block_on(client.verify_connection())?;
    let project = tempfile::tempdir()?;
    let output = tempfile::tempdir()?;
    let folder = project.path().join("Test folder");
    fs::create_dir(&folder)?;
    let text = folder.join("Notes α.txt");
    fs::write(&text, b"verified\x00bytes")?;
    for input in [&text, &folder] {
        let name = input.file_name().unwrap().to_str().unwrap();
        let source =
            WorkspaceFile::new(&client, input.to_str().unwrap(), name, input.is_dir()).unwrap();
        let target = output.path().join(name);
        let path = CString::new(target.as_os_str().as_bytes())?;
        let promise = Box::new(Promise::new(source, runtime.handle().clone()));
        let context = Box::into_raw(promise).cast();
        let saved = unsafe { write(context, path.as_ptr()) };
        unsafe { release(context) };
        ensure!(saved);
        let result = if input.is_dir() {
            target.join("Notes α.txt")
        } else {
            target
        };
        ensure!(fs::read(result)? == b"verified\x00bytes");
    }
    ensure!(fs::read_dir(output.path())?.count() == 2);
    Ok(())
}
