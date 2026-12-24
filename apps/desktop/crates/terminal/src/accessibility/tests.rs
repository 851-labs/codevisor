use super::*;
use crate::{screen::Screen, tests::viewport};
use alacritty_terminal::{
    index::{Column, Point, Side},
    selection::SelectionType,
};
use gpui::{
    accesskit::{NodeId, TextPosition},
    px,
};

fn text(screen: &Snapshot) -> String {
    screen
        .accessible_runs()
        .iter()
        .map(|run| run.text.as_str())
        .collect()
}

#[test]
fn text_runs_report_selected_glyphs_and_character_bounds_in_physical_pixels() {
    let mut screen = Screen::new(viewport());
    screen.write("a文e\u{301} foo".as_bytes(), false, false);
    let snapshot = screen.snapshot();
    let runs = snapshot.accessible_runs();
    let ids = [NodeId(7)];
    let caret = snapshot.text_selection(&runs, &ids).unwrap();
    assert_eq!(caret.anchor, caret.focus);
    assert_eq!(
        caret.focus,
        TextPosition {
            node: ids[0],
            character_index: 7
        }
    );
    let geometry = Geometry {
        width: px(7.),
        height: px(16.),
        ..Geometry::default()
    };
    let node = runs[0].node(geometry, 2., "JetBrains Mono", true);
    assert_eq!(node.value(), Some("a文e\u{301} foo"));
    assert_eq!(node.character_lengths(), &[1, 3, 3, 1, 1, 1, 1]);
    assert_eq!(node.word_starts(), &[0, 4]);
    assert_eq!(node.character_widths().unwrap()[1], 28.);
    assert_eq!(node.character_positions().unwrap()[2], 42.);
    assert_eq!(node.bounds().unwrap().height(), 32.);

    screen.local(Local::Select(
        SelectionType::Simple,
        Point::new(0, Column(2)),
        Side::Left,
    ));
    screen.local(Local::Extend(Point::new(0, Column(3)), Side::Right));
    let selection = screen.snapshot().text_selection(&runs, &ids).unwrap();
    assert_eq!(selection.anchor.character_index, 1);
    assert_eq!(selection.focus.character_index, 3);
}

#[test]
fn only_actual_visible_output_is_read_with_soft_wraps_joined_and_hidden_text_masked() {
    let mut screen = Screen::new(viewport());
    screen.write(b"0123456789abc\r\nx\x1b[8msecret\x1b[0my", false, false);
    assert_eq!(text(&screen.snapshot()), "0123456789abc\nx      y");
    screen.write(b"\r\nend", false, false);
    assert_eq!(text(&screen.snapshot()), "abc\nx      y\nend");
    screen.local(Local::Scroll(Scroll::Top));
    let snapshot = screen.snapshot();
    assert_eq!(text(&snapshot), "0123456789abc\nx      y");
    let ids = [NodeId(1), NodeId(2), NodeId(3)];
    assert_eq!(
        snapshot.text_selection(&snapshot.accessible_runs(), &ids),
        None
    );
    screen.local(Local::SelectAll);
    let snapshot = screen.snapshot();
    let selection = snapshot
        .text_selection(&snapshot.accessible_runs(), &ids)
        .unwrap();
    assert_eq!(
        selection.anchor,
        TextPosition {
            node: ids[0],
            character_index: 0
        }
    );
    assert_eq!(
        selection.focus,
        TextPosition {
            node: ids[2],
            character_index: 8
        }
    );
}

#[test]
fn long_terminal_rows_keep_a_valid_caret_and_word_boundaries_across_runs() {
    let mut viewport = viewport();
    viewport.size.cols = 300;
    let mut screen = Screen::new(viewport);
    screen.write(format!("{} abc", "x".repeat(256)).as_bytes(), false, false);
    let snapshot = screen.snapshot();
    let runs = snapshot.accessible_runs();
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[1].words, [2]);
    let ids = [NodeId(1), NodeId(2)];
    let selection = snapshot.text_selection(&runs, &ids).unwrap();
    assert_eq!(
        selection.focus,
        TextPosition {
            node: ids[1],
            character_index: 5
        }
    );
}

#[test]
fn the_accessible_document_includes_history_and_maps_selections_across_the_viewport() {
    let mut screen = Screen::new(viewport());
    screen.write(
        b"0123456789abc\r\nx\x1b[8msecret\x1b[0my\r\nend",
        false,
        false,
    );
    screen.set_accessible(true);
    let snapshot = screen.snapshot();
    assert_eq!(snapshot.cells.len(), 30);
    assert_eq!(snapshot.first_visible_row(), 1);
    let offscreen = snapshot.accessible_runs()[0].node(Geometry::default(), 2., "Mono", false);
    assert_eq!(offscreen.value(), Some("0123456789"));
    assert_eq!(offscreen.bounds(), None);
    assert_eq!(text(&snapshot), "0123456789abc\nx      y\nend");
    let ids = [NodeId(1), NodeId(2), NodeId(3), NodeId(4)];
    let caret = snapshot
        .text_selection(&snapshot.accessible_runs(), &ids)
        .unwrap();
    assert_eq!(
        caret.focus,
        TextPosition {
            node: ids[3],
            character_index: 3
        }
    );
    screen.local(Local::Scroll(Scroll::Top));
    screen.local(Local::SelectAll);
    let snapshot = screen.snapshot();
    assert_eq!(snapshot.first_visible_row(), 0);
    assert_eq!(text(&snapshot), "0123456789abc\nx      y\nend");
    let selection = snapshot
        .text_selection(&snapshot.accessible_runs(), &ids)
        .unwrap();
    assert_eq!(
        selection.anchor,
        TextPosition {
            node: ids[0],
            character_index: 0
        }
    );
    assert_eq!(selection.focus, caret.focus);
    screen.set_accessible(false);
    assert_eq!(text(&screen.snapshot()), "0123456789abc\nx      y");
}

#[test]
fn history_refreshes_once_after_output_stops_and_resets_discard_stale_text_immediately() {
    use std::time::{Duration, Instant};

    let mut screen = Screen::new(viewport());
    let now = Instant::now();
    screen.set_accessible(true);
    screen.write(b"old\r\n1\r\n2\r\n3", false, false);
    let before = screen.snapshot_at(now);
    assert_eq!(text(&before), "old\n1\n2\n3");
    assert_eq!(screen.accessibility_deadline(), None);

    screen.write(b"\r\nnew", false, false);
    let due = now + Duration::from_millis(500);
    assert_eq!(screen.accessibility_deadline(), Some(due));
    assert_eq!(text(&screen.snapshot_at(now)), text(&before));
    assert_eq!(text(&screen.snapshot_at(due)), "old\n1\n2\n3\nnew");
    assert_eq!(screen.accessibility_deadline(), None);

    screen.write(b"\x1b[2J\x1b[3J\x1b[Hclean\r\n4\r\n5\r\n6", false, false);
    assert_eq!(text(&screen.snapshot_at(due)), "clean\n4\n5\n6");
    screen.write(b"replayed\r\na\r\nb\r\nc", true, true);
    assert_eq!(text(&screen.snapshot_at(due)), "replayed\na\nb\nc");
    screen.set_accessible(false);
    assert!(screen.snapshot_at(due).document.is_none());
    assert_eq!(screen.accessibility_deadline(), None);
}

#[test]
fn native_selection_uses_utf16_offsets_and_masks_hidden_text_in_reverse_drags() {
    let mut screen = Screen::new(viewport());
    screen.write("😀\r\na文e\u{301}\x1b[8mx\x1b[0mb".as_bytes(), false, false);
    screen.local(Local::Select(
        SelectionType::Simple,
        Point::new(1, Column(5)),
        Side::Right,
    ));
    screen.local(Local::Extend(Point::new(1, Column(2)), Side::Left));
    let snapshot = screen.snapshot();
    let selected = snapshot.native_selection().unwrap();
    assert_eq!(selected.range, 4..9);
    assert_eq!(selected.text, "文e\u{301} b");
    let ids = [NodeId(1), NodeId(2)];
    let selection = snapshot
        .text_selection(&snapshot.accessible_runs(), &ids)
        .unwrap();
    assert_eq!(selection.anchor.character_index, 5);
    assert_eq!(selection.focus.character_index, 1);
}

#[test]
fn pending_wrap_places_the_caret_after_the_last_glyph_and_line_selection_includes_the_break() {
    let mut screen = Screen::new(viewport());
    screen.write("12345678文".as_bytes(), false, false);
    let snapshot = screen.snapshot();
    let ids = [NodeId(1), NodeId(2), NodeId(3)];
    let caret = snapshot
        .text_selection(&snapshot.accessible_runs(), &ids)
        .unwrap();
    assert_eq!(caret.focus.character_index, 9);
    screen.write(b"more\r\nnext", false, false);
    screen.local(Local::Select(
        SelectionType::Lines,
        Point::new(1, Column(1)),
        Side::Left,
    ));
    let snapshot = screen.snapshot();
    assert_eq!(
        snapshot.native_selection().unwrap().text,
        "12345678文more\n"
    );
    let selection = snapshot
        .text_selection(&snapshot.accessible_runs(), &ids)
        .unwrap();
    assert_eq!(
        selection.focus,
        TextPosition {
            node: ids[1],
            character_index: 5
        }
    );
}

#[test]
fn selecting_new_output_refreshes_a_cached_history_before_the_next_scheduled_refresh() {
    let mut screen = Screen::new(viewport());
    screen.set_accessible(true);
    screen.write(b"zero\r\none\r\ntwo\r\nthree", false, false);
    let now = std::time::Instant::now();
    let _ = screen.snapshot_at(now);
    screen.write(b"\r\nfour", false, false);
    screen.local(Local::Select(
        SelectionType::Semantic,
        Point::new(2, Column(2)),
        Side::Left,
    ));
    let snapshot = screen.snapshot_at(now);
    let selection = snapshot.native_selection().unwrap();
    assert_eq!(selection.text, "four");
    assert_eq!(selection.range, 19..23);
}
