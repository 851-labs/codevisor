use super::*;
use serde_json::json;

fn source() -> Arc<Client> {
    let client = Client::new("http://127.0.0.1:31415", None).unwrap();
    client.confirm_identity(None, json!({
        "id":"server","name":"Work","platform":"linux","version":"1","machineId":"installation"
    })).unwrap();
    Arc::new(client)
}

#[test]
fn a_path_is_for_the_original_connection_only_and_expires_with_its_source() {
    let files = source();
    let same = files.as_ref().clone();
    let path = "/w/two words.txt";
    let item = WorkspaceFile::new(&files, path, "two words.txt", false).unwrap();
    assert_eq!(item.path_on(&same), Some(path));
    assert!(item.path_on(&source()).is_none());
    assert!(item.attachable().is_ok());
    drop(files);
    assert!(item.path_on(&same).is_none());
    assert!(item.attachable().is_err());
}

#[test]
fn unverified_machines_cannot_offer_drags() {
    let client = Arc::new(Client::new("http://127.0.0.1:31415", None).unwrap());
    assert!(WorkspaceFile::new(&client, "/data/name", "name", false).is_none());
}

#[test]
fn names_and_machine_paths_must_agree_across_platforms() {
    for path in [
        "/project/file",
        r"C:\project\file",
        r"\\server\data\file",
        "C:/dir/file",
    ] {
        assert!(valid_entry(path, "file"));
    }
    for path in [
        "file",
        "project/file",
        "/project/another",
        "/dir/../file",
        "/a\nb/file",
        r"C:\dir\..\file",
    ] {
        assert!(!valid_entry(path, "file"));
    }
    assert!(!valid_entry("/x/..", ".."));
    assert!(!valid_entry("/x/", ""));
}

#[test]
fn directories_and_nonportable_names_cannot_be_uploaded_as_regular_files() {
    let files = source();
    for (name, folder) in [("folder", true), ("lpt1.txt", false), ("x\\y", false)] {
        let item = WorkspaceFile::new(&files, &format!("/project/{name}"), name, folder).unwrap();
        assert!(item.attachable().is_err());
    }
}

#[test]
fn streamed_copies_require_complete_bounded_data_including_for_unknown_lengths() {
    assert!(Transfer::new(10, Some(11)).is_err());
    let mut transfer = Transfer::new(10, None).unwrap();
    transfer.accept(9).unwrap();
    assert!(transfer.accept(u64::MAX).is_err());
    let mut transfer = Transfer::new(10, Some(4)).unwrap();
    assert!(transfer.accept(5).is_err());
    let mut short = Transfer::new(10, Some(4)).unwrap();
    short.accept(3).unwrap();
    assert!(short.finish().is_err());
    for total in [Some(4), None] {
        let mut transfer = Transfer::new(4, total).unwrap();
        transfer.accept(1).unwrap();
        transfer.accept(3).unwrap();
        assert_eq!(transfer.finish().unwrap(), 4);
    }
    assert_eq!(Transfer::new(1, Some(0)).unwrap().finish().unwrap(), 0);
}
