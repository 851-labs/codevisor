use super::{Display, Edit, INPUT_LIMIT, LINE_BYTES, LINE_LIMIT, PATCH_LIMIT, Part, Tool};
use gpui_component::diff::DiffSide;
use serde_json::json;
use std::sync::Arc;

fn edit(old: &str, new: &str) -> Edit {
    let tool = Tool::new(&json!({"kind":"edit","content":[{
        "type":"diff","path":"path\tspace\n--- a/other\n+++ b/other.rs","oldText":old,"newText":new
    }]}));
    let mut parts = tool.parts.into_iter();
    assert!(matches!(parts.next(), Some(Part::File(path)) if path.starts_with("path\tspace")));
    let Some(Part::Edit(change)) = parts.next() else {
        panic!("missing edit")
    };
    assert!(parts.next().is_none());
    change
}

fn lines(edit: &Edit) -> Vec<(DiffSide, usize, String)> {
    let [file] = edit.display().unwrap().files.as_ref() else {
        panic!("multiple files")
    };
    assert_eq!(file.language(), "rust");
    file.source_lines()
        .map(|(position, text)| (position.side(), position.line(), text.to_string()))
        .collect()
}

#[test]
fn source_lines_preserve_real_symbols_whitespace_and_unicode_without_gutters() {
    use DiffSide::*;
    let change = edit(
        "context\n-previous\n",
        "context\n\t  🦐    \n+actual\n\n  final",
    );
    assert!(change.display.get().is_none());
    assert_eq!(
        lines(&change),
        vec![
            (Modified, 1, "context".into()),
            (Original, 2, "-previous".into()),
            (Modified, 2, "\t  🦐    ".into()),
            (Modified, 3, "+actual".into()),
            (Modified, 4, "".into()),
            (Modified, 5, "  final".into()),
        ]
    );
    assert!(
        change
            .output
            .text
            .contains("--previous\n+\t  🦐    \n++actual\n+\n+  final")
    );
    assert!(!change.output.text.contains("other.rs"));
    assert!(Arc::ptr_eq(
        &change.display().unwrap().files,
        &change.display().unwrap().files
    ));
}

#[test]
fn creation_deletion_and_unterminated_replacement_are_selectable() {
    use DiffSide::*;
    assert_eq!(lines(&edit("", "hello")), [(Modified, 1, "hello".into())]);
    assert_eq!(lines(&edit("bye", "")), [(Original, 1, "bye".into())]);
    let changed = edit("before", "after");
    assert_eq!(
        lines(&changed),
        [
            (Original, 1, "before".into()),
            (Modified, 1, "after".into())
        ]
    );
    assert_ne!(changed.revision, edit("before", "after").revision);
}

#[test]
fn discontiguous_hunks_retain_line_numbers_and_omit_hidden_text() {
    let middle = (1..=20).map(|i| format!("line {i}\n")).collect::<String>();
    let change = edit(
        &format!("old\n{middle}last\n"),
        &format!("new\n{middle}also new\n"),
    );
    let visible = lines(&change);
    assert!(
        visible
            .iter()
            .any(|(side, n, text)| *side == DiffSide::Modified && *n == 22 && text == "also new")
    );
    assert!(visible.iter().all(|(_, n, _)| *n < 5 || *n > 18));
}

#[test]
fn malformed_and_oversized_patches_keep_the_text_viewer() {
    assert!(Display::parse("random", "rust").is_none());
    assert!(edit("", &"x".repeat(LINE_BYTES)).display().is_none());
    assert!(edit("", &"x\n".repeat(LINE_LIMIT)).display().is_none());
    let body = ("a".repeat(256) + "\n").repeat(PATCH_LIMIT / 256);
    let change = edit("", &body);
    assert!(change.display().is_none());
    assert_eq!(change.output.text.lines().count(), body.lines().count() + 1);
}

#[test]
fn large_edits_preserve_paged_before_and_after_with_authoritative_counts() {
    let old = "a".repeat(INPUT_LIMIT);
    let tool = Tool::new(
        &json!({"kind":"edit","content":[{"type":"diff","path":"large", "oldText":old, "newText":"new"}],
            "diffStats":[{"path":"large","added":1,"removed":1}]
        }),
    );
    assert_eq!((tool.added, tool.removed), (1, 1));
    assert!(
        matches!(tool.parts.as_slice(),[Part::File(_), Part::Code(before), Part::Code(after)]
        if before.label=="Before" && before.text.as_ref()==old && after.label=="After" && after.text=="new")
    );
}

#[test]
fn consecutive_edits_keep_their_own_path_links_even_for_the_same_file() {
    let tool = Tool::new(
        &json!({"kind":"edit", "locations":[{"path":"demo.rs"}], "content":[
            {"type":"diff","path":"demo.rs","oldText":"one","newText":"two"},
            {"type":"diff","path":"demo.rs","oldText":"three","newText":"four"}
        ]}),
    );
    assert!(matches!(tool.parts.as_slice(), [
        Part::File(first), Part::Edit(_), Part::File(second), Part::Edit(_)
    ] if first=="demo.rs" && first==second));
}

#[test]
fn unrelated_locations_remain_visible_once_before_the_edit() {
    let tool = Tool::new(
        &json!({"kind":"edit", "locations":[{"path":"link"},{"path":"link"},{"path":"demo.rs"}], "content":[
            {"type":"diff","path":"demo.rs","oldText":"one","newText":"two"}
        ]}),
    );
    assert!(matches!(tool.parts.as_slice(), [
        Part::File(first), Part::File(second), Part::Edit(_)
    ] if first=="link" && second=="demo.rs"));
}
