use super::{Model, can_expand, closed_folder, row};
use crate::tree::Listing;
use gpui::{Bounds, point, px, size};
use std::sync::Arc;

fn listing(entries: serde_json::Value) -> Listing {
    serde_json::from_value(serde_json::json!({"entries":entries})).unwrap()
}

fn nested(link: bool) -> Model {
    let mut model = Model::new("/work".into());
    model.list(
        "/work".into(),
        listing(serde_json::json!([
            {"name":"folder","path":"/work/folder","isDirectory":true,"isSymbolicLink":link},
            {"name":"file","path":"/work/file","isDirectory":false}
        ])),
    );
    model.open.insert("/work/folder".into());
    model.list(
        "/work/folder".into(),
        listing(serde_json::json!([
            {"name":"child","path":"/work/folder/child","isDirectory":true}
        ])),
    );
    model
}

#[test]
fn only_the_row_inside_the_scrolled_content_is_a_drop_target() {
    let bounds = Bounds::new(point(px(37.), px(143.)), size(px(200.), px(68.)));
    let at = |x, y| row(bounds, px(-11.5), point(px(x), px(y)));
    assert_eq!(at(47., 143.), Some(0));
    assert_eq!(at(140., 154.5), Some(1));
    assert_eq!(at(140., 210.), Some(3));
    assert_eq!(at(46., 143.), None);
    assert_eq!(at(227., 150.), None);
    assert_eq!(at(140., 142.), None);
    assert_eq!(at(140., 211.), None);
}

#[test]
fn search_files_and_open_folders_cannot_spring_open() {
    let mut model = nested(false);
    assert!(closed_folder(&model, 0).is_none());
    assert_eq!(closed_folder(&model, 1).unwrap().name, "child");
    assert!(closed_folder(&model, 2).is_none());
    assert!(closed_folder(&model, 3).is_none());
    model.searching = true;
    assert!(closed_folder(&model, 1).is_none());
}

#[test]
fn linked_folders_and_descendants_require_manual_navigation() {
    let mut model = nested(true);
    assert!(!can_expand(&model, 1, &model.rows[1].entry));
    model.open.clear();
    model.rebuild();
    assert!(closed_folder(&model, 0).is_none());
}

#[test]
fn reloading_the_same_path_invalidates_a_pending_hover() {
    let mut model = nested(false);
    let original = closed_folder(&model, 1).unwrap().clone();
    assert!(can_expand(&model, 1, &original));
    model.list(
        "/work/folder".into(),
        listing(serde_json::json!([
            {"name":"child","path":"/work/folder/child","isDirectory":true}
        ])),
    );
    let replacement = closed_folder(&model, 1).unwrap();
    assert_eq!(original.path, replacement.path);
    assert!(!Arc::ptr_eq(&original, replacement));
    assert!(!can_expand(&model, 1, &original));
}
