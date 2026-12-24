use super::{Archives, Receipt};

#[test]
fn a_rejected_archive_or_a_different_workspace_cannot_trigger_navigation() {
    let mut receipt = Receipt {
        workspace_id: "current".into(),
        archived: false,
    };
    assert!(receipt.confirm("current").is_err());
    receipt.archived = true;
    assert!(receipt.confirm("current").is_ok());
    assert!(receipt.confirm("other").is_err());
    assert!(
        serde_json::from_str::<Receipt>(r#"{"workspaceId":"current","deferred":true}"#).is_err()
    );
}

#[test]
fn overlapping_archives_are_scoped_to_the_owning_desk_and_workspace() {
    let first = Archives::default();
    let second = Archives::default();
    let lease = first.begin("workspace").unwrap();
    assert!(first.begin("different").is_ok());
    assert!(second.begin("workspace").is_ok());
    assert!(first.begin("workspace").is_err());
    drop(lease);
    assert!(first.begin("workspace").is_ok());
}
