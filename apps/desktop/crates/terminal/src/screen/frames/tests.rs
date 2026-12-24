use super::*;
use crate::{
    screen::{Local, Screen, Snapshot},
    tests::viewport,
};
use alacritty_terminal::grid::Scroll;

fn checked(screen: &mut Screen) -> Snapshot {
    let snapshot = screen.snapshot();
    let live = screen.term.renderable_content();
    assert_eq!(
        snapshot.cells.len(),
        snapshot.size.rows * snapshot.size.cols
    );
    assert_eq!(snapshot.offset, live.display_offset);
    assert_eq!(snapshot.cursor.point, live.cursor.point);
    assert_eq!(snapshot.mode, live.mode);
    for (i, entry) in live.display_iter.enumerate() {
        assert_eq!(
            snapshot.cells[i], *entry.cell,
            "cell {i} at {:?}",
            entry.point
        );
    }
    snapshot
}

#[test]
fn only_changed_rows_are_copied_and_old_snapshots_are_immutable() {
    let mut screen = Screen::new(viewport());
    screen.write(b"initial\r\nsecond\r\nlast", false, false);
    let first = checked(&mut screen);
    screen.write(b"\x1b[2;1H", false, false);
    screen.local(Local::SelectAll);
    let selected = checked(&mut screen);
    assert!(selected.selection.is_some());
    assert_ne!(first.cursor.point, selected.cursor.point);
    assert!(Arc::ptr_eq(&first.cells.lines, &selected.cells.lines));
    screen.write(b"Third", false, false);
    let changed = checked(&mut screen);
    for (i, (a, b)) in first
        .cells
        .lines
        .iter()
        .zip(changed.cells.lines.iter())
        .enumerate()
    {
        assert_eq!(Arc::ptr_eq(a, b), i != 1);
    }
    assert_eq!(first.cells[10].c, 's');
    assert_eq!(changed.cells[10].c, 'T');
    assert!(changed.cells.get(30).is_none());
}

#[test]
fn scrolling_reuses_the_overlapping_lines_and_revalidates_their_contents() {
    let mut screen = Screen::new(viewport());
    screen.write(b"one\r\ntwo\r\nthree", false, false);
    let before = checked(&mut screen);
    screen.write(b"\r\nfour", false, false);
    let after = checked(&mut screen);
    assert!(Arc::ptr_eq(&before.cells.lines[1], &after.cells.lines[0]));
    assert!(Arc::ptr_eq(&before.cells.lines[2], &after.cells.lines[1]));
    screen.local(Local::Scroll(Scroll::Delta(1)));
    let older = checked(&mut screen);
    assert!(Arc::ptr_eq(&after.cells.lines[0], &older.cells.lines[1]));
    screen.write(b"\r\nfive\x1b[1;1HZ", false, false);
    checked(&mut screen);
    screen.local(Local::Follow);
    checked(&mut screen);
}

#[test]
fn a_wrapped_wide_cell_can_update_the_previous_row() {
    let mut screen = Screen::new(viewport());
    screen.write("123456789界".as_bytes(), false, false);
    let old = checked(&mut screen);
    assert!(old.cells[9].flags.contains(Flags::LEADING_WIDE_CHAR_SPACER));
    screen.write(b"\x1b[2;1H", false, false);
    checked(&mut screen);
    screen.write(b"z", false, false);
    let next = checked(&mut screen);
    assert!(
        !next.cells[9]
            .flags
            .contains(Flags::LEADING_WIDE_CHAR_SPACER)
    );
    assert!(old.cells[9].flags.contains(Flags::LEADING_WIDE_CHAR_SPACER));
}

#[test]
fn styles_zero_width_marks_and_links_update_without_changing_the_base_character() {
    let mut screen = Screen::new(viewport());
    let mut previous = checked(&mut screen);
    for text in [
        "\rx",
        "\r\x1b[31mx",
        "\u{301}",
        "\r\x1b]8;;https://example.org\x07x\x1b]8;;\x07",
        "\r\x1b[0mx",
    ] {
        screen.write(text.as_bytes(), false, false);
        let next = checked(&mut screen);
        assert_ne!(previous.cells[0], next.cells[0]);
        assert!(!Arc::ptr_eq(&previous.cells.lines[0], &next.cells.lines[0]));
        previous = next;
    }
}

#[test]
fn alternating_screens_resize_replay_and_reset_preserve_complete_frames() {
    let mut screen = Screen::new(viewport());
    screen.set_accessible(true);
    for input in [
        "one\r\ntwo\r\nthree\r\nfour",
        "\x1b[?1049h",
        "\x1b[2Jsecond",
        "\x1b[?1049l",
        "\x1b[?2026hsync",
        "\x1b[?2026l",
    ] {
        screen.write(input.as_bytes(), true, false);
        checked(&mut screen);
    }
    for (cols, rows) in [(7, 4), (20, 2), (10, 3)] {
        let mut view = viewport();
        view.size.cols = cols;
        view.size.rows = rows;
        screen.resize(view);
        checked(&mut screen);
    }
    screen.write(b"fresh", true, true);
    let snapshot = checked(&mut screen);
    assert_eq!(snapshot.cells[0].c, 'f');
    assert_eq!(snapshot.offset, 0);
    screen.reset();
    let blank = checked(&mut screen);
    assert!(blank.cells.iter().all(|c| c.c == ' '));
}

#[test]
fn overwriting_a_wide_cell_off_screen_updates_the_last_visible_spacer() {
    let mut screen = Screen::new(viewport());
    screen.write(
        "one\r\ntwo\r\n123456789界\x1b[3;1H".as_bytes(),
        false,
        false,
    );
    screen.local(Local::Scroll(Scroll::Delta(1)));
    let before = checked(&mut screen);
    assert_eq!(before.offset, 1);
    assert!(
        before.cells[29]
            .flags
            .contains(Flags::LEADING_WIDE_CHAR_SPACER)
    );
    screen.write(b"x", false, false);
    let after = checked(&mut screen);
    assert!(
        !after.cells[29]
            .flags
            .contains(Flags::LEADING_WIDE_CHAR_SPACER)
    );
}

#[test]
fn mixed_terminal_updates_match_the_terminal_grid_after_every_packet() {
    let mut screen = Screen::new(viewport());
    let chunks = [
        "\x1b[H",
        "\x1b[3;8H",
        " ",
        "zz",
        "春🌱",
        "\r",
        "\n",
        "\r\n",
        "\t",
        "\x08",
        "\x1b[1;1H",
        "\x1b[2;1H",
        "\x1b[2;3r",
        "\x1b[r",
        "\x1b[2P",
        "\x1b[2M",
        "\x1b[2L",
        "\x1bM",
        "\x1b7",
        "\x1b8",
        "\x1b[2K",
        "\x1b[K",
        "\x1b[J",
        "\x1b[1J",
        "\x1b[31m",
        "\x1b[0m",
        "\x1b[1@",
        "\x1b[1S",
        "\x1b[1T",
        "a\u{301}",
        "\x1b[2A",
        "\x1b[2B",
        "\x1b[2X",
        "\x1b[3G",
        "\x1b[2;10H",
    ];
    let mut state = 77u32;
    for packet in 0..2400 {
        if packet >= 1200 {
            match packet % 17 {
                0 => {
                    screen.local(Local::Scroll(Scroll::Delta(1)));
                }
                8 => {
                    screen.local(Local::Follow);
                }
                _ => {}
            }
        }
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        for _ in 0..(state % 6 + 1) {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            let chunk = chunks[(state as usize >> 8) % chunks.len()];
            screen.write(chunk.as_bytes(), false, false);
        }
        checked(&mut screen);
    }
}
