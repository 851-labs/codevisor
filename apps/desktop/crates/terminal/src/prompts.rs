//! Prompt anchors for the server's OSC 133 shell integrations.
use std::{collections::BTreeSet, ops::Bound};

use alacritty_terminal::{
    Term,
    event::EventListener,
    grid::{Dimensions, Scroll},
    index::{Column, Line, Point},
    term::{Config, TermMode, cell::Flags},
    vte::ansi::Handler,
};

use crate::{protocol::Size, screen::Prompt};

pub(super) const BATCH: usize = 512;

pub(super) struct Prompts {
    rows: BTreeSet<usize>,
    origin: usize,
    history: usize,
    click: Option<ClickMode>,
    input: Option<Point<usize>>,
}

impl Prompts {
    pub fn new(config: &mut Config) -> Self {
        // A full ring buffer otherwise hides how many rows were evicted. Allow
        // one batch of growth, then restore the normal limit before publishing.
        let history = config.scrolling_history;
        config.scrolling_history += 2 * BATCH;
        Self {
            rows: BTreeSet::new(),
            origin: 0,
            history,
            click: None,
            input: None,
        }
    }

    pub fn mark<T: EventListener>(&mut self, term: &mut Term<T>, marker: Marker) {
        if term.mode().contains(TermMode::ALT_SCREEN) {
            return;
        }
        match marker {
            Marker::Clear => {
                self.rows.clear();
                self.origin = 0;
                self.input = None;
                self.click = None;
            }
            Marker::Start {
                fresh,
                primary,
                click,
            } => {
                self.input = None;
                if fresh && primary {
                    self.click = click;
                }
                if fresh && term.grid().cursor.point.column.0 != 0 {
                    term.carriage_return();
                    term.linefeed();
                }
                if primary {
                    let cursor = term.grid().cursor.point;
                    let row = self.origin + term.history_size() + cursor.line.0 as usize;
                    self.rows.insert(row);
                    if matches!(self.click, Some(ClickMode::Absolute | ClickMode::Relative)) {
                        self.input = Some(Point::new(row, cursor.column));
                    }
                }
            }
            Marker::Input if self.click == Some(ClickMode::Line) => {
                let cursor = term.grid().cursor.point;
                self.input = Some(Point::new(
                    self.origin + term.history_size() + cursor.line.0 as usize,
                    cursor.column,
                ));
            }
            Marker::Input => {}
            Marker::Output => {
                self.input = None;
                self.click = None;
            }
        }
    }

    pub fn click_target<T>(&self, term: &Term<T>) -> Option<(ClickMode, usize)> {
        let start = self.input?;
        let mode = self.click?;
        let top = self.origin + term.history_size();
        if let Some(row) = start.line.checked_sub(top) {
            return Some((mode, row * term.columns() + start.column.0));
        }
        // A long, wrapped input can continue onto a visible row after resizing.
        let first = start.line.checked_sub(self.origin)?;
        let continued = (first..term.history_size()).all(|row| {
            term.grid()[term.topmost_line() + row][term.last_column()]
                .flags
                .contains(Flags::WRAPLINE)
        });
        (mode == ClickMode::Line && continued).then_some((mode, 0))
    }

    pub fn trim<T>(&mut self, term: &mut Term<T>) {
        if term.history_size() <= self.history || term.mode().contains(TermMode::ALT_SCREEN) {
            return;
        }
        let capacity = self.history + 2 * BATCH;
        if term.history_size() == capacity {
            // A single large scroll command can exceed the spare rows. Drop
            // ambiguous anchors instead of assigning them to unrelated output.
            self.rows.clear();
            self.input = None;
        }
        self.origin += term.history_size() - self.history;
        while self.rows.first().is_some_and(|&row| row < self.origin) {
            self.rows.pop_first();
        }
        term.grid_mut().update_history(self.history);
        term.grid_mut().update_history(capacity);
    }

    pub fn jump<T: EventListener>(&self, term: &mut Term<T>, direction: Prompt) {
        if term.mode().contains(TermMode::ALT_SCREEN) {
            return;
        }
        let top = self.origin + term.history_size() - term.grid().display_offset();
        let row = match direction {
            Prompt::Previous => self.rows.range(..top).next_back(),
            Prompt::Next => self
                .rows
                .range((Bound::Excluded(top), Bound::Unbounded))
                .next(),
        };
        if let Some(&row) = row {
            let delta = (top as i64 - row as i64) as i32;
            term.scroll_display(Scroll::Delta(delta));
        }
    }

    pub fn resize<T>(&mut self, term: &mut Term<T>, size: Size) {
        if term.columns() == size.cols || (self.rows.is_empty() && self.input.is_none()) {
            term.resize(size);
        } else if term.mode().contains(TermMode::ALT_SCREEN) {
            // The primary grid is inaccessible while a TUI owns the screen.
            self.rows.clear();
            self.input = None;
            term.resize(size);
        } else {
            let before = logical_rows(term);
            let input = self.input.and_then(|p| {
                let row = p.line.checked_sub(self.origin)?;
                logical_point(term, &before, row, p.column)
            });
            let cursor = input.and_then(|start| {
                let cursor = &term.grid().cursor;
                if self.click != Some(ClickMode::Line) || cursor.input_needs_wrap {
                    return None;
                }
                let row = term.history_size() + cursor.point.line.0 as usize;
                let point = logical_point(term, &before, row, cursor.point.column)?;
                (point.line == start.line && point >= start).then_some(point)
            });
            term.resize(size);
            let after = logical_rows(term);
            self.input = input
                .and_then(|p| grid_point(term, &after, p))
                .map(|p| Point::new(self.origin + p.line, p.column));
            // Alacritty reflows the cursor by column count alone. A wide prompt
            // can gain or lose a spacer, shifting the cursor within the input.
            if self.input.is_some()
                && term.history_size() < self.history + 2 * BATCH
                && let Some(p) = cursor.and_then(|p| grid_point(term, &after, p))
                && let Some(row) = p.line.checked_sub(term.history_size())
            {
                let cursor = &mut term.grid_mut().cursor;
                cursor.point = Point::new(Line(row as i32), p.column);
                cursor.input_needs_wrap = false;
            }
            self.rows = self
                .rows
                .iter()
                .filter_map(|row| {
                    let logical = before.partition_point(|&i| i <= row - self.origin) - 1;
                    after.get(logical).map(|i| self.origin + i)
                })
                .collect();
        }
        self.trim(term);
    }
}

fn logical_point<T>(
    term: &Term<T>,
    starts: &[usize],
    row: usize,
    column: Column,
) -> Option<Point<usize>> {
    if row >= term.total_lines() {
        return None;
    }
    let line = starts.partition_point(|&i| i <= row).checked_sub(1)?;
    let prefix = (starts[line]..row)
        .map(|i| row_width(term, i))
        .sum::<usize>();
    Some(Point::new(line, column + prefix))
}

fn grid_point<T>(term: &Term<T>, starts: &[usize], point: Point<usize>) -> Option<Point<usize>> {
    let end = starts
        .get(point.line + 1)
        .copied()
        .unwrap_or(term.total_lines());
    let mut col = point.column.0;
    for row in *starts.get(point.line)?..end {
        let width = row_width(term, row);
        if col < width {
            return Some(Point::new(row, Column(col)));
        }
        col -= width;
    }
    None
}

// A wide glyph that would straddle the right margin moves to the next row.
// Its padding cell does not contribute to the input's logical column.
fn row_width<T>(term: &Term<T>, row: usize) -> usize {
    let line = term.topmost_line() + row;
    let spacer = term.grid()[line][term.last_column()]
        .flags
        .contains(Flags::LEADING_WIDE_CHAR_SPACER);
    term.columns() - usize::from(spacer)
}

fn logical_rows<T>(term: &Term<T>) -> Vec<usize> {
    let first = term.topmost_line().0;
    let last = term.last_column();
    (first..=term.bottommost_line().0)
        .filter(|&i| {
            i == first
                || !term.grid()[Line(i - 1)][last]
                    .flags
                    .contains(Flags::WRAPLINE)
        })
        .map(|i| (i - first) as usize)
        .collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ClickMode {
    Line,
    Absolute,
    Relative,
}

pub(super) enum Marker {
    Start {
        fresh: bool,
        primary: bool,
        click: Option<ClickMode>,
    },
    Input,
    Output,
    Clear,
}

impl Marker {
    pub fn parse(action: &[u8], options: &[&[u8]]) -> Option<Self> {
        let fresh = match action {
            b"A" | b"N" | b"L" => true,
            b"P" => false,
            b"B" | b"I" => return Some(Self::Input),
            b"C" | b"D" => return Some(Self::Output),
            _ => return None,
        };
        let kind = options.iter().find_map(|s| s.strip_prefix(b"k="));
        let primary = action != b"L" && matches!(kind, None | Some(b"i"));
        let click = match options
            .iter()
            .find_map(|s| s.strip_prefix(b"click_events="))
        {
            Some(b"1") => Some(ClickMode::Absolute),
            Some(b"2") => Some(ClickMode::Relative),
            _ if options.contains(&b"cl=line".as_slice()) => Some(ClickMode::Line),
            _ => None,
        };
        Some(Self::Start {
            fresh,
            primary,
            click,
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        screen::{Local, Prompt, Screen},
        tests::viewport,
    };

    fn jump(screen: &mut Screen, prompt: Prompt) -> char {
        screen.local(Local::Prompt(prompt));
        screen.snapshot().cells[0].c
    }

    #[test]
    fn replayed_prompts_span_frames_and_skip_continuations_and_redraws() {
        let mut screen = Screen::new(viewport());
        screen.write(b"header\r\n\x1b]13", true, false);
        screen.write(
            b"3;A;cl=line\x07\x1b]133;P;k=i\x07A\r\n\x1b]133;P;k=s\x07+\r\nout\r\n",
            true,
            false,
        );
        screen.write(
            b"\x1b]133;P;k=i\x1b\\B\r\nout\r\none\r\ntwo\r\n\x1b]133;A\x07C",
            false,
            false,
        );
        assert_eq!(jump(&mut screen, Prompt::Previous), 'B');
        assert_eq!(jump(&mut screen, Prompt::Previous), 'A');
        assert_eq!(jump(&mut screen, Prompt::Previous), 'A');
        assert_eq!(jump(&mut screen, Prompt::Next), 'B');
        assert_eq!(jump(&mut screen, Prompt::Next), 'o');
        assert_eq!(screen.snapshot().offset, 0);
    }

    #[test]
    fn fresh_line_markers_handle_unterminated_output_while_redraw_markers_preserve_it() {
        let mut screen = Screen::new(viewport());
        screen.write(b"out\x1b]133;A\x1b\\$\x1b]133;P;k=i\x07 ", false, false);
        assert_eq!(screen.snapshot().cells[10].c, '$');
        assert_eq!(screen.snapshot().cursor.point.column.0, 2);
    }

    #[test]
    fn prompt_navigation_survives_reflow_and_discards_superseded_history() {
        let mut screen = Screen::new(viewport());
        screen.write(
            b"abcdefghijklmnop\r\n\x1b]133;A\x07$ hi\r\na\r\nb\r\nc",
            true,
            false,
        );
        let mut wide = viewport();
        wide.size.cols = 20;
        screen.resize(wide);
        assert_eq!(jump(&mut screen, Prompt::Previous), '$');
        screen.write(b"new\r\n1\r\n2\r\n3\r\n4", true, true);
        assert_eq!(jump(&mut screen, Prompt::Previous), '2');
        screen.write(b"\x1b[?1049h\x1b]133;A\x07alt\x1b[?1049l", false, false);
        assert_eq!(jump(&mut screen, Prompt::Previous), '2');
    }

    #[test]
    fn jumping_after_history_rollover_finds_only_retained_prompts() {
        let mut screen = Screen::new(viewport());
        screen.write(b"\x1b]133;A\x07old\r\n", false, false);
        screen.write(&b"x\r\n".repeat(9_998), false, false);
        screen.write(b"\x1b]133;A\x07$\r\n1\r\n2\r\n3\r\n4\r\n5", false, false);
        assert_eq!(jump(&mut screen, Prompt::Previous), '$');
        assert_eq!(jump(&mut screen, Prompt::Previous), '$');
        screen.write(b"\x1b[3J\r\na\r\nb\r\nc\r\nd", false, false);
        assert_eq!(jump(&mut screen, Prompt::Previous), 'b');
    }
}
