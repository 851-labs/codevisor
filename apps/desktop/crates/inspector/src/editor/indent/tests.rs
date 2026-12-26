use super::{Change, Key, Rope};

#[test]
fn return_copies_only_the_prefix_before_the_caret() {
    for (line, at, expected) in [
        ("  if π:\n        nested", 8, "\n  "),
        ("   paragraph", 1, "\n "),
        ("\t  pair {}", 9, "\n\t  "),
        ("  \u{a0} one", 5, "\n  "),
        ("  x\n\t\t•", 6, "\n\t\t"),
        ("  x\n", 4, "\n"),
        ("  x", 0, "\n"),
    ] {
        let change = Change::new(&Rope::from(line), at..at, Key::Return);
        assert_eq!(change.text, expected, "{line:?}");
        assert_eq!(change.range, at..at);
        assert!(!change.select);
    }
}

#[test]
fn replacing_an_identical_newline_still_moves_the_caret_to_the_next_line() {
    let original = Rope::from("one\ntwo");
    let edit = Change::new(&original, 3..4, Key::Return);
    assert_eq!(original.slice(edit.range.clone()), edit.text.as_str());
    assert_eq!(edit.selection_after(), 4..4);
    let indented = Rope::from("  a\n  b");
    let edit = Change::new(&indented, 3..6, Key::Return);
    assert_eq!(indented.slice(edit.range.clone()), edit.text.as_str());
    assert_eq!(edit.selection_after(), 6..6);
}

#[test]
fn replacing_a_selection_uses_the_indent_at_its_start() {
    let edit = Change::new(&Rope::from("left\n    abc\n   right"), 7..16, Key::Return);
    assert_eq!(edit.range, 7..16);
    assert_eq!(edit.text, "\n  ");
}

#[test]
fn tab_indents_all_selected_lines_including_empty_ones_but_not_the_following_line() {
    let text = Rope::from("α\n\nb\nγ");
    let block = Change::new(&text, 0..6, Key::Tab);
    assert_eq!(block.range, 0..6);
    assert_eq!(block.text, "  α\n  \n  b\n");
    assert!(block.select);
    let partial = Change::new(&text, 4..5, Key::Tab);
    assert_eq!(partial.range, 4..6);
    assert_eq!(partial.text, "  b\n");
    assert!(partial.select);
}

#[test]
fn a_single_tab_at_the_cursor_inserts_two_spaces() {
    let edit = Change::new(&Rope::from("雪山"), 3..3, Key::Tab);
    assert_eq!(edit.range, 3..3);
    assert_eq!(edit.text, "  ");
    assert!(!edit.select);
}

#[test]
fn shift_tab_removes_one_tab_or_at_most_two_spaces_per_touched_line() {
    let text = Rope::from("\t  abc\n \tx\n  y\n z\n   w\nno indent\n");
    let edit = Change::new(&text, 0..text.len(), Key::Backtab);
    assert_eq!(edit.text, "  abc\n\tx\ny\nz\n w\nno indent\n");
    assert!(edit.select);
    let single = Change::new(&text, 2..2, Key::Backtab);
    assert_eq!(single.range, 0..7);
    assert_eq!(single.text, "  abc\n");
}

#[test]
fn changing_a_block_retains_crlf_and_the_absence_of_a_final_newline() {
    let text = Rope::from("begin\r\n    🐚\r\n\tend");
    let edit = Change::new(&text, 10..text.len(), Key::Backtab);
    assert_eq!(edit.range, 7..text.len());
    assert_eq!(edit.text, "  🐚\r\nend");
}
