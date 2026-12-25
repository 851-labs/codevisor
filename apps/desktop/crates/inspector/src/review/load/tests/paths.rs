use super::*;

#[test]
fn comparison_switch_preserves_manual_folds_for_matching_paths_only() {
    use crate::review::files::{Folds, Viewed};

    let mut viewed = Viewed::default();
    for path in ["expanded", "changed", "seen", "new"] {
        viewed.0.insert(path.into(), "first".into());
    }
    let page = |root, revision, paths: &[&str]| {
        let files = paths
            .iter()
            .map(|&path| {
                json!({
                    "path":path, "status":"modified", "oldText":"a", "newText":"b",
                    "fingerprint": if path == "changed" { revision } else { "first" }
                })
            })
            .collect();
        Page::prepare(comparison(root, revision, Value::Array(files)), None, None).unwrap()
    };
    let old = page(
        "/repo",
        "first",
        &["manual", "expanded", "changed", "seen", "gone"],
    );
    let saved = Folds::capture(&old, &viewed, |path| path != "expanded");
    let next = ["seen", "manual", "changed", "expanded", "fresh", "new"];
    let other = page("/other", "second", &next);
    assert_eq!(saved.restore(&other, &viewed), ["seen", "expanded", "new"]);
    let current = page("/repo", "second", &next);
    assert_eq!(saved.restore(&current, &viewed), ["seen", "manual", "new"]);
}

#[test]
fn git_tilde_directories_are_literal_even_after_a_rename() {
    let data = comparison(
        "/repo",
        "two",
        json!([
            {"path":"src/main.rs","status":"modified","oldText":"one","newText":"two"},
            {"path":"~/config","oldPath":"~/draft","status":"renamed","oldText":"x","newText":"x"}
        ]),
    );
    let mut changes = Changes::new(None);
    refresh(&mut changes, data.clone());
    let page = changes.page().unwrap();
    assert_eq!(page.prepared.files.len(), 2);
    assert!(!page.contains("~/config"));
    assert!(page.contains("/repo/~/config"));
    select(&mut changes, Some("/repo/~/config".into()));
    assert_eq!(changes.page().unwrap().open_path(), Some("/repo/~/config"));
    let renamed = Page::prepare(data, Some("/repo/~/draft".into()), None).unwrap();
    assert_eq!(renamed.open_path(), Some("/repo/~/config"));
}

#[test]
fn invalid_paths_and_duplicate_files_cannot_become_review_targets() {
    for (root, path) in [
        ("relative", "a"),
        ("/repo/../other", "a"),
        ("/repo", "/elsewhere"),
        ("/repo", "a/../b"),
        ("/repo", "~/../outside"),
        ("/repo", "~/.git/config"),
        ("/repo", "~//outside"),
        ("/repo", "a\0b"),
        ("/repo", ".git/config"),
        ("/repo", r"C:\elsewhere"),
        (r"C:\repo", r"..\outside"),
        (r"C:\repo", r"\\host\share\a"),
        (r"C:\repo", "a:stream"),
    ] {
        let data = comparison(root, "one", json!([{"path":path, "status":"added"}]));
        assert!(Page::prepare(data, None, None).is_err(), "{root} {path}");
    }
    let rename = comparison(
        "/repo",
        "one",
        json!([
            {"path":"valid", "oldPath":"../invalid", "status":"renamed"}
        ]),
    );
    assert!(Page::prepare(rename, None, None).is_err());
    assert!(Page::prepare(files("one", &["a", "a"]), None, None).is_err());
    let data = files("one", &[r"src/a\b"]);
    let page = Page::prepare(data, Some(r"/repo/src/a\b".into()), None).unwrap();
    assert_eq!(page.open_path(), Some(r"/repo/src/a\b"));
}
