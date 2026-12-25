use super::{Model, listing, tree};

#[test]
fn search_reports_skipped_folders_even_when_no_file_matched() {
    let mut model = tree();
    model.begin_search("unavailable").unwrap();
    model.finish_search(listing(r#"{"entries":[],"skippedDirectories":1}"#));
    assert_eq!(
        model.search_notice,
        Some("Some folders couldn’t be searched.")
    );
    model.begin_search("lib").unwrap();
    assert!(model.search_notice.is_none());
    model.finish_search(listing(
        r#"{"entries":[],"skippedDirectories":2,"truncated":true}"#,
    ));
    assert!(
        model
            .search_notice
            .unwrap()
            .starts_with("Search limit reached.")
    );
}

#[test]
fn choosing_a_folder_excludes_other_matches_and_searches_inside_it() {
    let mut model = tree();
    let prefix = model.folder_query("/repo/src").unwrap();
    assert_eq!(prefix, "src/");
    assert_eq!(model.search_root(), None);
    assert_eq!(
        model.begin_search(&prefix).unwrap(),
        "/v1/fs/entries?path=%2Frepo%2Fsrc&showHidden=true"
    );
    model.finish_search(listing(
        r#"{"path":"/repo/src","entries":[
        {"path":"/repo/src/lib.rs","name":"lib.rs","isDirectory":false},
        {"path":"/repo/other-src/lib.rs","name":"lib.rs","isDirectory":false}
    ]}"#,
    ));
    assert_eq!(model.rows.len(), 1);
    assert_eq!(model.rows[0].entry.path, "/repo/src/lib.rs");
    assert_eq!(model.search_root(), Some("/repo/src"));
    let url = model.begin_search("src/lib").unwrap();
    assert_eq!(url, "/v1/fs/search?path=%2Frepo%2Fsrc&query=lib");
}

#[test]
fn a_replaced_directory_cannot_receive_follow_up_searches_or_restore_late_results() {
    let mut model = tree();
    model.folder_query("/repo/src").unwrap();
    model.begin_search("src/lib").unwrap();
    model.list("/repo".into(), listing(r#"{"entries":[{"name":"src","path":"/repo/src","isDirectory":true,"isSymbolicLink":true}]}"#));
    model.finish_search(listing(
        r#"{"entries":[{"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false}]}"#,
    ));
    assert!(model.rows.is_empty());
    assert!(model.begin_search("src/notes").is_none());
    assert_eq!(model.search_root(), None);
    assert!(model.search_notice.is_some());
    model.begin_search("");
    assert_eq!(model.search_root(), Some("/repo"));
    assert!(model.folder_query("/repo/src").is_none());
    assert_eq!(
        model.begin_search("src/notes").unwrap(),
        "/v1/fs/search?path=%2Frepo&query=src%2Fnotes"
    );
}

#[test]
fn a_folder_only_redirects_its_own_searches_and_only_accepts_its_own_listings() {
    let mut model = tree();
    model.folder_query("/repo/src").unwrap();
    model.begin_search("src/lib").unwrap();
    model.finish_search(listing(r#"{"path":"/repo","entries":[{"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false}]}"#));
    assert!(model.rows.is_empty());
    assert!(model.search_notice.is_some());
    assert_eq!(
        model.begin_search("../lib").unwrap(),
        "/v1/fs/search?path=%2Frepo&query=..%2Flib"
    );
    assert!(model.search_notice.is_none());
}

#[test]
fn a_windows_folder_uses_native_search_separators_with_a_readable_prefix() {
    let root = r"C:\Work";
    let mut model = Model::new(root.into());
    model.list(
        root.into(),
        listing(r#"{"entries":[{"name":"A & B","path":"C:\\Work\\A & B","isDirectory":true}]}"#),
    );
    let prefix = model.folder_query(r"C:\Work\A & B").unwrap();
    assert_eq!(prefix, "A & B/");
    assert_eq!(
        model.begin_search("A & B/nested/readme").unwrap(),
        "/v1/fs/search?path=C%3A%5CWork%5CA%20%26%20B&query=nested%5Creadme"
    );
    model.finish_search(listing(r#"{"path":"c:/work/A & B","entries":[{"name":"readme.md","path":"C:\\Work\\A & B\\nested\\readme.md","isDirectory":false}]}"#));
    assert_eq!(model.rows.len(), 1);
}
