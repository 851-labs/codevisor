use super::{Source, prepare};
use desktop_core::WorkspaceFile;

fn drag_origin() -> std::sync::Arc<desktop_core::Client> {
    let client = desktop_core::Client::new("http://127.0.0.1:9", None).unwrap();
    let machine = serde_json::from_value(serde_json::json!({
        "id":"server","name":"Work","platform":"linux","version":"1","machineId":"local"
    }))
    .unwrap();
    client.bind_local(&machine).unwrap();
    std::sync::Arc::new(client)
}

#[tokio::test]
async fn a_closed_tree_never_imports_a_matching_path_on_the_client() {
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().join("attachments");
    let path = profile.path().join("team.txt");
    std::fs::write(&path, b"private local file").unwrap();
    let owner = drag_origin();
    let file = WorkspaceFile::new(&owner, path.to_str().unwrap(), "team.txt", false).unwrap();
    drop(owner);
    let result = prepare(
        root.clone(),
        vec![Source::File(path.clone()), Source::Workspace(file)],
    )
    .await;
    assert!(result.is_err());
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
    assert_eq!(std::fs::read(&path).unwrap(), b"private local file");
}

#[tokio::test]
async fn a_folder_drop_does_not_leave_an_attachment_or_request_an_archive() {
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().join("attachments");
    let owner = drag_origin();
    let dir = WorkspaceFile::new(&owner, "/project/team", "team", true).unwrap();
    let result = prepare(root.clone(), vec![Source::Workspace(dir)]).await;
    assert!(
        result
            .err()
            .is_some_and(|e| e.to_string().contains("folder"))
    );
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
}
