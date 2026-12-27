use super::*;

#[test]
fn files_frames_wait_for_a_successful_listing_even_when_the_folder_is_empty() {
    assert!(Model::default().root_ready(false, None).is_err());
    let mut model = Model::new("/repo".into());
    assert!(!model.root_ready(true, None).unwrap());
    assert!(model.root_ready(false, None).is_err());

    model.list("/repo".into(), listing(r#"{"path":"/repo","entries":[]}"#));
    assert!(model.root_ready(false, None).unwrap());
    model.prepare_refresh();
    assert!(!model.root_ready(true, None).unwrap());
    assert!(model.root_ready(false, Some("unavailable")).is_err());

    model.failed("/repo");
    assert!(model.root_ready(false, None).is_err());
    assert!(tree().root_ready(false, None).unwrap());
}

#[test]
fn only_the_root_and_expanded_directories_in_view_are_checked() {
    let mut model = tree();
    assert_eq!(model.visible_folders(0..3), ["/repo", "/repo/src"]);
    assert_eq!(model.visible_folders(1..2), ["/repo", "/repo/src"]);
    assert_eq!(model.visible_folders(2..3), ["/repo"]);
    model.open.clear();
    model.rebuild();
    assert_eq!(model.visible_folders(0..2), ["/repo"]);
    model.search(Some(vec![]));
    assert!(model.visible_folders(0..3).is_empty());
    let mut empty = Model::new("/repo".into());
    assert!(empty.visible_folders(0..0).is_empty());
    empty.list("/repo".into(), listing(r#"{"entries":[]}"#));
    assert_eq!(empty.visible_folders(0..0), ["/repo"]);
}

#[test]
fn a_visible_subfolder_requires_every_ancestor_to_be_open_and_not_a_link() {
    let mut model = tree();
    model.list(
        "/repo/src".into(),
        listing(
            r#"{"entries":[
        {"path":"/repo/src/update","name":"update","isDirectory":true}
    ]}"#,
        ),
    );
    model.expand_folder("/repo/src/update");
    model.list(
        "/repo/src/update".into(),
        listing(
            r#"{"entries":[
        {"path":"/repo/src/update/r","name":"r","isDirectory":false}
    ]}"#,
        ),
    );
    assert!(model.visible_folders(2..3).contains(&"/repo/src/update"));
    model.open.remove("/repo/src");
    model.rebuild();
    assert_eq!(model.visible_folders(0..2), ["/repo"]);
    model.list(
        "/repo".into(),
        listing(
            r#"{"entries":[
        {"path":"/repo/src","name":"src","isDirectory":true,"isSymbolicLink":true}
    ]}"#,
        ),
    );
    model.expand_folder("/repo/src");
    model.list(
        "/repo/src".into(),
        listing(
            r#"{"entries":[
        {"path":"/repo/src/update","name":"update","isDirectory":true}
    ]}"#,
        ),
    );
    model.expand_folder("/repo/src/update");
    model.list("/repo/src/update".into(), listing(r#"{"entries":[]}"#));
    assert_eq!(model.visible_folders(0..3), ["/repo"]);
}

#[test]
fn unchanged_entries_do_not_revoke_an_existing_file_action() {
    let mut model = tree();
    model.select(1, false, false);
    let selection = model.selected_roots();
    assert_eq!(selection.len(), 1);
    let result = model.update_visible(
        "/repo/src",
        listing(
            r#"{"path":"/repo/src","entries":[
        {"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false}
    ]}"#,
        ),
    );
    assert!(result.is_none());
    assert!(model.matches_selection(&selection));
    let replacement = model
        .update_visible(
            "/repo/src",
            listing(
                r#"{"path":"/repo/src","entries":[
        {"name":"new.rs","path":"/repo/src/new.rs","isDirectory":false}
    ]}"#,
            ),
        )
        .unwrap();
    assert!(replacement.contains("/repo/src/lib.rs"));
    assert!(!model.matches_selection(&selection));
    assert_eq!(model.rows[1].entry.name, "new.rs");
}

#[test]
fn a_changed_parent_retires_children_and_late_or_inconsistent_responses_are_ignored() {
    let mut model = tree();
    for source in [
        r#"{"path":"/other","entries":[]}"#,
        r#"{"path":"/repo","entries":[],"truncated":true}"#,
        r#"{"path":"/repo","entries":[],"skippedDirectories":1}"#,
        r#"{"entries":[]}"#,
    ] {
        assert!(model.update_visible("/repo", listing(source)).is_none());
        assert_eq!(model.rows.len(), 3);
    }
    let removed = model
        .update_visible("/repo", listing(r#"{"path":"/repo","entries":[]}"#))
        .unwrap();
    assert!(removed.contains("/repo/src/lib.rs"));
    let late = listing(
        r#"{"path":"/repo/src","entries":[{"name":"new","path":"/repo/src/new","isDirectory":false}]}"#,
    );
    assert!(model.update_visible("/repo/src", late).is_none());
    assert!(model.rows.is_empty());
}

#[test]
fn a_collapsed_folder_or_a_new_search_rejects_in_flight_results() {
    let mut model = tree();
    model.open.clear();
    model.rebuild();
    let changed = || listing(r#"{"path":"/repo/src","entries":[]}"#);
    assert!(model.update_visible("/repo/src", changed()).is_none());
    model.expand_folder("/repo/src");
    model.rebuild();
    assert_eq!(model.rows.len(), 3);
    model.search(Some(vec![]));
    assert!(model.update_visible("/repo/src", changed()).is_none());
    model.search(None);
    assert_eq!(model.rows.len(), 3);
}

#[test]
fn mixed_windows_separators_work_and_an_internal_git_directory_is_hidden() {
    let mut model = Model::new("D:/Project/".into());
    let start = listing(
        r#"{"path":"D:\\Project","entries":[
        {"path":"D:\\Project\\source","name":"source","isDirectory":true}
    ]}"#,
    );
    model.list(model.root.clone(), start);
    model.expand_folder(r"D:\Project\source");
    model.list(r"D:\Project\source".into(), listing(r#"{"entries":[]}"#));
    assert_eq!(
        model.visible_folders(0..1),
        ["D:/Project/", r"D:\Project\source"]
    );
    let next = listing(
        r#"{"path":"d:\\project\\source","entries":[
        {"path":"D:\\Project\\source\\.GIT","name":".GIT","isDirectory":true},
        {"path":"D:\\Project\\source\\new","name":"new","isDirectory":false}
    ]}"#,
    );
    assert!(model.update_visible(r"D:\Project\source", next).is_some());
    assert_eq!(model.rows.len(), 2);
    assert_eq!(model.rows[1].entry.name, "new");
}

#[test]
fn a_malformed_sibling_cannot_silently_prune_an_open_folder() {
    let mut model = tree();
    for malformed in [
        r#"{"path":"/other/file","name":"file","isDirectory":false}"#,
        r#"{"path":"/repo/child/file","name":"file","isDirectory":false}"#,
        r#"{"path":"/repo/file","name":"file","isDirectory":false}"#,
    ] {
        let update = listing(&format!(
            r#"{{"path":"/repo","entries":[{{"path":"/repo/file","name":"file","isDirectory":false}},{malformed}]}}"#
        ));
        assert!(model.update_visible("/repo", update).is_none());
        assert!(model.open.contains("/repo/src"));
        assert_eq!(model.rows[1].entry.path, "/repo/src/lib.rs");
    }
}
