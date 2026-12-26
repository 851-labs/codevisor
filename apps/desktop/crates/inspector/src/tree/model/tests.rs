use super::*;

fn listing(json: &str) -> Listing {
    serde_json::from_str(json).unwrap()
}

fn tree() -> Model {
    let mut tree = Model::new("/repo".into());
    tree.list(
        "/repo".into(),
        listing(
            r#"{"entries":[
        {"name":".git","path":"/repo/.git","isDirectory":true},
        {"name":"src","path":"/repo/src","isDirectory":true},
        {"name":".env","path":"/repo/.env","isDirectory":false}
    ]}"#,
        ),
    );
    tree.open.insert("/repo/src".into());
    tree.list(
        "/repo/src".into(),
        listing(r#"{"entries":[{"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false}]}"#),
    );
    tree
}

mod search;
mod visible;

#[test]
fn expansion_and_search_preserve_order_and_hide_git() {
    let mut tree = tree();
    assert_eq!(
        tree.rows
            .iter()
            .map(|r| (r.entry.name.as_str(), r.depth))
            .collect::<Vec<_>>(),
        [("src", 0), ("lib.rs", 1), (".env", 0)]
    );
    tree.search(Some(vec![]));
    assert!(tree.rows.is_empty());
    tree.search(None);
    assert_eq!(tree.find("lib"), Some(1));
    tree.select(1, false, false);
    tree.open.clear();
    tree.rebuild();
    assert!(tree.selection.is_empty());
    assert_eq!(tree.rows.len(), 2);
}

#[test]
fn a_home_alias_expands_once_and_later_listings_cannot_redirect_the_tree() {
    let mut model = Model::new("~/repo".into());
    model.list(
        "~/repo".into(),
        listing(
            r#"{"path":"/work/repo","entries":[
        {"name":"a","path":"/work/repo/a","isDirectory":false}
    ]}"#,
        ),
    );
    assert_eq!(model.root, "/work/repo");
    assert_eq!(model.index("/work/repo/a"), Some(0));
    model.list(
        "/work/repo".into(),
        listing(
            r#"{"path":"/elsewhere","entries":[
        {"name":"a","path":"/elsewhere/a","isDirectory":false}
    ]}"#,
        ),
    );
    assert_eq!(model.root, "/work/repo");
    assert!(model.rows.is_empty());
}

#[test]
fn range_selection_and_delete_do_not_duplicate_descendants() {
    let mut tree = tree();
    tree.select(2, false, false);
    tree.select(0, true, false);
    assert_eq!(tree.selection.len(), 3);
    let targets = |tree: &Model| {
        tree.selected_roots()
            .iter()
            .map(|e| e.path.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(targets(&tree), ["/repo/src", "/repo/.env"]);
    tree.select(0, false, true);
    assert_eq!(targets(&tree), ["/repo/src/lib.rs", "/repo/.env"]);
    tree.invalidate(["/repo/src"]);
    assert!(!tree.open.contains("/repo/src"));
    assert_eq!(tree.selected_paths(), ["/repo/.env"]);
    assert_eq!(tree.rows.len(), 1);
    assert_eq!(tree.position(), None);
}

#[test]
fn refreshing_a_parent_retires_old_descendants_and_their_late_listings() {
    let mut model = tree();
    model.select_path("/repo/src/lib.rs");
    let selection = model.selected_roots();
    model.list(
        "/repo".into(),
        listing(
            r#"{"entries":[
        {"name":"src","path":"/repo/src","isDirectory":false}
    ]}"#,
        ),
    );
    model.list(
        "/repo/src".into(),
        listing(
            r#"{"entries":[
        {"name":"late","path":"/repo/src/late","isDirectory":false}
    ]}"#,
        ),
    );
    assert!(!model.requested("/repo/src"));
    assert!(!model.matches_selection(&selection));
    assert!(model.selection.is_empty());
    assert!(!model.available("/repo/src/lib.rs", false));
    assert!(!model.available("/repo/src", true));
    assert!(model.available("/repo/src", false));
    model.list(
        "/repo".into(),
        listing(
            r#"{"entries":[
        {"name":"src","path":"/repo/src","isDirectory":true}
    ]}"#,
        ),
    );
    model.open.insert("/repo/src".into());
    model.rebuild();
    assert_eq!(model.rows.len(), 1);
}

#[test]
fn replacing_a_selected_file_with_a_directory_never_selects_its_replacement() {
    let mut model = tree();
    model.select_path("/repo/.env");
    model.list(
        "/repo".into(),
        listing(r#"{"entries":[{"name":".env","path":"/repo/.env","isDirectory":true}]}"#),
    );
    assert!(model.available("/repo/.env", true));
    assert!(model.selected_roots().is_empty());
    assert!(model.position().is_none());
}

#[test]
fn stale_and_collapsed_listings_are_not_actionable_on_reopening() {
    let mut model = tree();
    model.select(1, false, false);
    let entries = model.selected_roots();
    assert!(model.matches_selection(&entries));
    model.select(0, false, false);
    assert!(!model.matches_selection(&entries));
    model.open.clear();
    model.rebuild();
    model.prepare_refresh();
    model.open.insert("/repo/src".into());
    model.rebuild();
    assert_eq!(model.find("lib"), None);
    model.list(
        "/repo/src".into(),
        listing(
            r#"{"entries":[
        {"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false}
    ]}"#,
        ),
    );
    model.select(1, false, false);
    assert!(!model.matches_selection(&entries));
    assert!(model.row_index(&entries[0]).is_none());
    model.failed("/repo/src");
    assert!(model.index("/repo/src").is_some());
    assert!(model.index("/repo/src/lib.rs").is_none());
}

#[test]
fn search_invalidation_preserves_posix_backslashes_and_drops_only_whole_subtrees() {
    let mut model = tree();
    model.search(Some(
        listing(
            r#"{"entries":[
        {"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false},
        {"name":"src\\file","path":"/repo/src\\file","isDirectory":false},
        {"name":"lib.rs","path":"/repo/src2/lib.rs","isDirectory":false},
        {"name":"outside","path":"/repo-other/outside","isDirectory":false},
        {"name":"secret","path":"/repo/.git/secret","isDirectory":false},
        {"name":"other","path":"/repo/fake","isDirectory":false}
    ]}"#,
        )
        .entries,
    ));
    model.select_all();
    assert_eq!(model.selection.len(), 3);
    model.invalidate(["/repo/src"]);
    assert_eq!(
        model.selected_paths(),
        [r"/repo/src\file", "/repo/src2/lib.rs"]
    );
    model.search(None);
    assert!(model.index("/repo/src").is_none());
    assert_eq!(model.index("/repo/.env"), Some(0));
}

#[test]
fn renamed_windows_subtrees_move_expansion_and_forget_old_spellings() {
    let mut model = Model::new("C:/Repo/".into());
    model.list(
        model.root.clone(),
        listing(
            r#"{"entries":[
        {"name":"src","path":"C:\\Repo\\src","isDirectory":true},
        {"name":"src2","path":"C:\\Repo\\src2","isDirectory":true}
    ]}"#,
        ),
    );
    for folder in [
        r"C:\Repo",
        r"C:\Repo\src",
        r"C:\Repo\src\nested",
        r"C:\Repo\src2",
    ] {
        model.expand_folder(folder);
    }
    assert!(model.available(r"c:\repo", true));
    assert!(!model.open.contains(r"C:\Repo"));
    model.select(0, false, false);
    model.renamed("c:/repo/SRC", r"C:\Repo\code");
    assert_eq!(model.rows.len(), 1);
    assert!(model.open.contains(r"C:\Repo\code\nested"));
    assert!(model.open.contains(r"C:\Repo\src2"));
    assert!(!model.open.contains(r"C:\Repo\src"));
    model.list(
        model.root.clone(),
        listing(
            r#"{"entries":[
        {"name":"code","path":"C:\\Repo\\code","isDirectory":true}
    ]}"#,
        ),
    );
    assert_eq!(model.single(), Some(r"C:\Repo\code"));
}

#[test]
fn active_file_selection_waits_for_its_listing_but_yields_to_an_explicit_click() {
    let mut model = Model::new("/repo".into());
    model.select_path("/repo/a");
    model.list(
        "/repo".into(),
        listing(r#"{"entries":[{"name":"a","path":"/repo/a","isDirectory":false}]}"#),
    );
    assert_eq!(model.single(), Some("/repo/a"));
    model.select_path("/repo/b");
    model.select(0, false, false);
    model.list("/repo".into(), listing(r#"{"entries":[{"name":"a","path":"/repo/a","isDirectory":false},{"name":"b","path":"/repo/b","isDirectory":false}]}"#));
    assert_eq!(model.single(), Some("/repo/a"));
}

#[test]
fn active_file_follows_a_pending_search_and_uses_the_server_spelling() {
    let mut model = Model::new(r"C:\work".into());
    model.search(Some(Vec::new()));
    model.select_path("c:/work/docs/INDEX.md");
    model.search(Some(
        listing(r#"{"entries":[{"name":"index.md","path":"C:\\work\\docs\\index.md","isDirectory":false}]}"#).entries
    ));
    assert_eq!(model.single(), Some(r"C:\work\docs\index.md"));
    assert_eq!(model.position(), Some(0));

    let mut model = tree();
    model.select_path("/repo/SRC/lib.rs");
    model.rebuild();
    assert_eq!(model.single(), None);
}

#[test]
fn rename_and_copy_follow_the_selection_even_when_the_cursor_was_toggled_off() {
    let mut tree = tree();
    tree.select(2, false, false);
    tree.select(1, false, true);
    assert_eq!(tree.single(), None);
    assert_eq!(tree.selected_paths(), ["/repo/src/lib.rs", "/repo/.env"]);
    tree.select(1, true, true);
    assert_eq!(tree.position(), Some(1));
    assert_eq!(tree.single(), Some("/repo/.env"));
}

#[test]
fn refining_a_prefix_keeps_the_first_matching_row() {
    let mut tree = tree();
    tree.search(Some(
        listing(
            r#"{"entries":[
            {"name":"index.html","path":"/repo/index.html","isDirectory":false},
            {"name":"Info.plist","path":"/repo/Info.plist","isDirectory":false}
        ]}"#,
        )
        .entries,
    ));
    tree.select(tree.find("i").unwrap(), false, false);
    assert_eq!(tree.find("in"), Some(0));
    assert_eq!(tree.find("inf"), Some(1));
}

#[test]
fn a_collapsed_cursor_does_not_reappear_after_the_last_row_was_deselected() {
    let mut tree = tree();
    tree.select(1, false, false);
    tree.select(1, false, true);
    tree.open.clear();
    tree.rebuild();
    tree.open.insert("/repo/src".into());
    tree.rebuild();
    assert_eq!(tree.position(), None);
}

#[test]
fn a_known_link_is_not_a_transfer_folder_or_parent() {
    let mut model = tree();
    model.list(
        "/repo".into(),
        listing(r#"{"entries":[{"name":"src","path":"/repo/src","isDirectory":true,"isSymbolicLink":true}]}"#),
    );
    assert!(!model.available("/repo/src", true));
    assert!(!model.available("/repo/src/nested", true));
    assert!(model.available("/repo", true));
}

#[test]
fn repeated_entries_cannot_produce_duplicate_rows_in_a_directory_or_search() {
    let mut model = Model::new("/repo".into());
    let entries = || {
        listing(
            r#"{"entries":[
        {"name":"one.md","path":"/repo/one.md","isDirectory":false},
        {"name":"two.md","path":"/repo/two.md","isDirectory":false},
        {"name":"one.md","path":"/repo/one.md","isDirectory":false}
    ]}"#,
        )
    };
    let check = |model: &Model| {
        let names = model
            .rows
            .iter()
            .map(|row| row.entry.name.as_str())
            .collect::<Vec<_>>();
        assert_eq!(names, ["one.md", "two.md"]);
    };
    model.list("/repo".into(), entries());
    check(&model);
    model.search(Some(entries().entries));
    check(&model);
}
