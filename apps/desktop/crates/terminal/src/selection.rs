use alacritty_terminal::{
    Term,
    event::EventListener,
    grid::Dimensions,
    index::{Boundary, Column, Line, Point, Side},
    selection::{Selection, SelectionRange, SelectionType},
    term::cell::{Flags, LineLength},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Adjustment {
    Left,
    Right,
    Up,
    Down,
    PageUp,
    PageDown,
    Home,
    End,
}

#[derive(Default)]
pub(super) struct Direction {
    pub reversed: bool,
    leftward: bool,
}

impl Direction {
    fn endpoints(&self, range: SelectionRange) -> (Point, Point) {
        let (mut anchor, mut head) = if self.reversed {
            (range.end, range.start)
        } else {
            (range.start, range.end)
        };
        if range.is_block && self.reversed != self.leftward {
            std::mem::swap(&mut anchor.column, &mut head.column);
        }
        (anchor, head)
    }

    fn track(&mut self, anchor: Point, head: Point) {
        self.reversed = head < anchor;
        self.leftward = head.column < anchor.column;
    }

    pub fn extend<T>(&mut self, term: &mut Term<T>, head: Point, side: Side) {
        let Some(mut selection) = term.selection.take() else {
            return;
        };
        let mut extent = selection.clone();
        extent.include_all();
        if let Some(range) = extent.to_range(term) {
            self.track(self.endpoints(range).0, head);
        }
        selection.update(head, side);
        term.selection = Some(selection);
    }

    pub fn adjust<T: EventListener>(&mut self, term: &mut Term<T>, adjustment: Adjustment) {
        let Some(range) = term.selection.as_ref().and_then(|s| s.to_range(term)) else {
            return;
        };
        let (mut anchor, mut head) = self.endpoints(range);
        if !range.is_block {
            anchor = glyph_start(term, anchor);
            head = glyph_start(term, head);
        }
        let mut head = adjustment.move_head(term, head);
        if !range.is_block {
            head = glyph_start(term, head);
        }
        let ty = if range.is_block {
            SelectionType::Block
        } else {
            SelectionType::Simple
        };
        let mut selection = Selection::new(ty, anchor, Side::Left);
        selection.update(head, Side::Right);
        selection.include_all();
        self.track(anchor, head);
        term.selection = Some(selection);
        term.scroll_to_point(head);
    }
}

fn glyph_start<T>(term: &Term<T>, mut point: Point) -> Point {
    if point.column.0 > 0 && term.grid()[point].flags.contains(Flags::WIDE_CHAR_SPACER) {
        point.column -= 1;
    }
    point
}

pub(super) fn select_all<T>(term: &Term<T>) -> Option<Selection> {
    let start = Point::new(term.topmost_line(), Column(0));
    let end = (start.line.0..=term.bottommost_line().0)
        .rev()
        .find_map(|row| {
            let line = Line(row);
            let length = term.grid()[line].line_length().0;
            length
                .checked_sub(1)
                .map(|index| Point::new(line, Column(index)))
        })?;
    let mut selection = Selection::new(SelectionType::Simple, start, Side::Left);
    selection.update(end, Side::Right);
    Some(selection)
}

impl Adjustment {
    fn move_head<T>(self, term: &Term<T>, head: Point) -> Point {
        let top = term.topmost_line();
        let bottom = term.bottommost_line();
        let has_text = |i: &i32| term.grid()[Line(*i)].line_length().0 > 0;
        let beginning = Point::new(top, Column(0));
        let end = || {
            let line = (top.0..=bottom.0)
                .rev()
                .find(has_text)
                .map(Line)
                .unwrap_or(head.line);
            Point::new(line, term.last_column())
        };
        let page = term.screen_lines();
        match self {
            Self::Left | Self::Right => self.horizontal(term, head),
            Self::Up if head.line == top => Point::new(top, Column(0)),
            Self::Up => Point::new(head.line - 1, head.column),
            Self::Down => (head.line.0 + 1..=bottom.0)
                .find(has_text)
                .map_or(Point::new(head.line, term.last_column()), |i| {
                    Point::new(Line(i), head.column)
                }),
            Self::PageUp if head.line - page >= top => Point::new(head.line - page, head.column),
            Self::PageDown if head.line + page <= bottom => {
                Point::new(head.line + page, head.column)
            }
            Self::Home | Self::PageUp => beginning,
            Self::End | Self::PageDown => end(),
        }
    }

    fn horizontal<T>(self, term: &Term<T>, head: Point) -> Point {
        let grid = term.grid();
        let mut p = head;
        let mut length = grid[p.line].line_length();
        loop {
            let next = if self == Self::Left {
                p.sub(term, Boundary::Grid, 1)
            } else {
                p.add(term, Boundary::Grid, 1)
            };
            if next == p {
                return head;
            }
            if next.line != p.line {
                length = grid[next.line].line_length();
            }
            p = next;
            if p.column < length
                && !grid[p]
                    .flags
                    .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                return p;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Adjustment::*;
    use crate::{
        screen::{Local, Screen},
        tests::viewport,
    };
    use alacritty_terminal::{
        index::{Column, Point, Side},
        selection::SelectionType,
    };

    #[test]
    fn shift_arrows_move_the_dragged_end_across_wide_glyphs_and_the_original_anchor() {
        let mut screen = Screen::new(viewport());
        screen.write("a文bcd".as_bytes(), false, false);
        screen.local(Local::Select(
            SelectionType::Simple,
            Point::new(0, Column(3)),
            Side::Right,
        ));
        screen.local(Local::Extend(Point::new(0, Column(1)), Side::Left));
        for (direction, expected) in [(Left, "a文b"), (Right, "文b"), (Right, "b"), (Right, "bc")]
        {
            screen.local(Local::Adjust(direction));
            assert_eq!(screen.selected_text().as_deref(), Some(expected));
        }
    }

    #[test]
    fn selection_skips_unwritten_cells_and_scrolls_its_active_end_into_view() {
        let mut screen = Screen::new(viewport());
        screen.write(b"top\r\nmid\r\nabc\r\n\r\nxyz", false, false);
        screen.local(Local::Select(
            SelectionType::Semantic,
            Point::new(0, Column(1)),
            Side::Left,
        ));
        screen.local(Local::Adjust(Right));
        assert_eq!(screen.selected_text().as_deref(), Some("abc\n\nx"));
        screen.local(Local::Adjust(PageUp));
        assert_eq!(screen.snapshot().offset, 1);
        screen.local(Local::Adjust(Home));
        assert_eq!(screen.snapshot().offset, 2);
        screen.local(Local::Adjust(End));
        assert_eq!(screen.selected_text().as_deref(), Some("abc\n\nxyz"));
        assert_eq!(screen.snapshot().offset, 0);
    }

    #[test]
    fn shrinking_a_selection_ending_on_a_wide_spacer_moves_one_glyph() {
        let mut screen = Screen::new(viewport());
        screen.write("a文b".as_bytes(), false, false);
        screen.local(Local::Select(
            SelectionType::Simple,
            Point::new(0, Column(0)),
            Side::Left,
        ));
        screen.local(Local::Extend(Point::new(0, Column(2)), Side::Right));
        assert_eq!(screen.selected_text().as_deref(), Some("a文"));
        screen.local(Local::Adjust(Left));
        assert_eq!(screen.selected_text().as_deref(), Some("a"));
    }

    #[test]
    fn select_all_preserves_internal_line_breaks_without_copying_unused_rows() {
        let mut area = viewport();
        area.size.rows = 7;
        let mut screen = Screen::new(area);
        screen.local(Local::SelectAll);
        assert_eq!(screen.selected_text(), None);
        screen.write("line\r\n\r\n1234567890文".as_bytes(), false, false);
        screen.local(Local::SelectAll);
        assert_eq!(
            screen.selected_text().as_deref(),
            Some("line\n\n1234567890文")
        );
    }
}
