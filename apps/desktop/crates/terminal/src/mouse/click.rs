use alacritty_terminal::{
    term::{TermMode, cell::Flags},
    vte::ansi::CursorShape,
};
use gpui::{Context, Modifiers, Pixels, Point};

use crate::{TerminalPane, links::Link, prompts::ClickMode, screen::Snapshot};

#[derive(PartialEq, Eq)]
pub(super) enum Click {
    Link(Link),
    Move(String),
}

impl TerminalPane {
    pub(super) fn click_target(
        &self,
        position: Point<Pixels>,
        modifiers: Modifiers,
        cx: &Context<Self>,
    ) -> Option<Click> {
        if modifiers.modified() {
            return self
                .link_under_pointer(position, modifiers, cx)
                .map(Click::Link);
        }
        if !self.writable() || !self.ime.text.is_empty() {
            return None;
        }
        let (screen, index) = self.screen_index(position)?;
        screen.prompt_motion(index).map(Click::Move)
    }
}

impl Snapshot {
    fn prompt_motion(&self, at: usize) -> Option<String> {
        let (mode, start) = self.prompt_click?;
        if !self.settings.click_to_move
            || self.offset != 0
            || self.selection.is_some()
            || self.cursor.shape == CursorShape::Hidden
            || self
                .mode
                .intersects(TermMode::ALT_SCREEN | TermMode::MOUSE_MODE)
        {
            return None;
        }
        let cols = self.size.cols;
        let cursor = self.cursor.point.line.0 as usize * cols + self.caret_column;
        if cursor < start || at / cols < start / cols {
            return None;
        }
        if mode != ClickMode::Line {
            if !self.settings.mouse_reporting || at < start || at >= self.cells.len() {
                return None;
            }
            let origin = if mode == ClickMode::Relative {
                start / cols
            } else {
                0
            };
            return Some(format!(
                "\x1b[<0;{};{}M",
                at % cols + 1,
                at / cols - origin + 1
            ));
        }
        let mut end = (start / cols + 1) * cols;
        while end < self.cells.len() && self.cells[end - 1].flags.contains(Flags::WRAPLINE) {
            end += cols;
        }
        if self.cursor.point.line.0 as usize * cols >= end || at >= end || end > self.cells.len() {
            return None;
        }
        let length = self
            .cells
            .range(start..end)
            .rposition(|cell| cell.c != ' ' || cell.flags.contains(Flags::WIDE_CHAR_SPACER))
            .map_or(start, |i| start + i + 1);
        let mut target = at.clamp(start, length.max(cursor));
        if target > start && self.cells[target].flags.contains(Flags::WIDE_CHAR_SPACER) {
            target -= 1;
        }
        let range = cursor.min(target)..cursor.max(target);
        let count = self
            .cells
            .range(range)
            .filter(|cell| {
                !cell
                    .flags
                    .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            })
            .count();
        let prefix = if self.mode.contains(TermMode::APP_CURSOR) {
            'O'
        } else {
            '['
        };
        let arrow = if target < cursor { 'D' } else { 'C' };
        (count != 0).then(|| format!("\x1b{prefix}{arrow}").repeat(count))
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        screen::{Local, Screen},
        tests::viewport,
    };
    use alacritty_terminal::grid::Scroll;

    #[test]
    fn motion_is_limited_to_the_marked_input_and_counts_glyphs_across_wrapped_rows() {
        let mut screen = Screen::new(viewport());
        screen.write(
            "\x1b]133;A;cl=line\x07\x1b]133;P;k=i\x07$ \x1b]133;B\x07123456文e\u{301}x".as_bytes(),
            false,
            false,
        );
        let snapshot = screen.snapshot();
        assert_eq!(snapshot.prompt_motion(8), Some("\x1b[D".repeat(3)));
        assert_eq!(snapshot.prompt_motion(9), Some("\x1b[D".repeat(3)));
        assert_eq!(snapshot.prompt_motion(0), Some("\x1b[D".repeat(9)));
        assert_eq!(snapshot.prompt_motion(21), None);
        screen.write(b"\x1b[?1h\x1b[2D", false, false);
        assert_eq!(
            screen.snapshot().prompt_motion(19),
            Some("\x1bOC".repeat(2))
        );
        screen.local(Local::SelectAll);
        assert_eq!(screen.snapshot().prompt_motion(9), None);
    }

    #[test]
    fn clicks_never_type_in_unmarked_output_scrollback_or_after_prompt_execution() {
        let mut screen = Screen::new(viewport());
        screen.write(b"\x1b]133;A\x07$ \x1b]133;B\x07abc", false, false);
        assert_eq!(screen.snapshot().prompt_motion(2), None);
        screen.write(
            b"\r\n1\r\n2\r\n\x1b]133;A;cl=line\x07$ \x1b]133;B\x07abc",
            false,
            false,
        );
        screen.local(Local::Scroll(Scroll::Top));
        assert_eq!(screen.snapshot().prompt_motion(22), None);
        screen.local(Local::Scroll(Scroll::Bottom));
        assert_eq!(
            screen.snapshot().prompt_motion(22),
            Some("\x1b[D".repeat(3))
        );
        screen.write(b"\x1b]133;C\x07", false, false);
        assert_eq!(screen.snapshot().prompt_motion(22), None);
    }

    #[test]
    fn fish_requests_a_single_sgr_press_in_screen_or_prompt_coordinates() {
        let mut screen = Screen::new(viewport());
        for (event, expected) in [(1, "\x1b[<0;6;3M"), (2, "\x1b[<0;6;2M")] {
            screen.write(
                format!("prior\r\n\x1b]133;A;click_events={event};cl=line\x07> fish").as_bytes(),
                false,
                true,
            );
            let snapshot = screen.snapshot();
            assert_eq!(snapshot.prompt_motion(1), None);
            assert_eq!(snapshot.prompt_motion(25).as_deref(), Some(expected));
            screen.write(b"\x1b]133;C\x07", false, false);
            assert_eq!(screen.snapshot().prompt_motion(25), None);
        }
        screen.write(b"\x1b]133;A;click_events=9\x07$ ", false, true);
        assert_eq!(screen.snapshot().prompt_motion(7), None);
    }

    #[test]
    fn changing_split_width_preserves_input_after_a_wide_prompt_and_soft_wrap() {
        let mut screen = Screen::new(viewport());
        screen.write(
            "\r\n\r\n\x1b]133;A;cl=line\x0712345文> \x1b]133;B\x07abcdefg".as_bytes(),
            false,
            false,
        );
        for cols in [10, 20, 6, 12] {
            let mut size = viewport();
            size.size.cols = cols;
            screen.resize(size);
            let snapshot = screen.snapshot();
            let first = snapshot.cells.iter().position(|c| c.c == 'a').unwrap();
            assert_eq!(
                snapshot.prompt_motion(first),
                Some("\x1b[D".repeat(7)),
                "width {cols}"
            );
            assert_eq!(
                snapshot.prompt_motion(first - 1),
                Some("\x1b[D".repeat(7)),
                "width {cols}"
            );
        }
    }

    #[test]
    fn a_wrapped_input_can_start_above_the_viewport_after_resizing() {
        let mut wide = viewport();
        wide.size.cols = 20;
        let mut screen = Screen::new(wide);
        screen.write(
            "\x1b]133;A;cl=line\x0712345文> \x1b]133;B\x07abcdefg".as_bytes(),
            false,
            false,
        );
        let mut narrow = viewport();
        narrow.size.cols = 6;
        screen.resize(narrow);
        let snapshot = screen.snapshot();
        assert_eq!(snapshot.cells[0].c, 'c');
        assert_eq!(snapshot.prompt_motion(0), Some("\x1b[D".repeat(5)));
        screen.write(b"!", false, false);
        assert_eq!(screen.snapshot().cells[5].c, '!');
    }

    #[test]
    fn a_prompt_filling_the_right_margin_counts_the_pending_wrap_as_the_end() {
        let mut screen = Screen::new(viewport());
        screen.write(
            b"\x1b]133;A;cl=line\x07$ \x1b]133;B\x0712345678",
            false,
            false,
        );
        let snapshot = screen.snapshot();
        assert_eq!(snapshot.prompt_motion(2), Some("\x1b[D".repeat(8)));
        assert_eq!(snapshot.prompt_motion(9).as_deref(), Some("\x1b[D"));
        assert_eq!(snapshot.prompt_motion(10), None);
    }

    #[test]
    fn disabling_click_to_move_suppresses_both_prompt_protocols_without_resetting_output() {
        let mut screen = Screen::new(viewport());
        for marker in ["cl=line", "click_events=1"] {
            screen.configure(Default::default());
            let data = format!("\x1b]133;A;{marker}\x07$ \x1b]133;B\x07abc");
            screen.write(data.as_bytes(), false, true);
            assert!(screen.snapshot().prompt_motion(2).is_some());
            screen
                .configure(crate::settings::Settings::parse("cursor-click-to-move = false").into());
            assert_eq!(screen.snapshot().prompt_motion(2), None);
        }
    }
}
