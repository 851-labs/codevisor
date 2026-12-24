use std::ops::Range;

use alacritty_terminal::{index::Point, vte::ansi::CursorShape};
use gpui::accesskit::{NodeId, TextPosition, TextSelection};

use super::Run;
use crate::screen::Snapshot;

pub(crate) struct NativeSelection {
    pub range: Range<usize>,
    pub text: String,
}

#[derive(Clone, Copy)]
struct Position {
    run: usize,
    character: usize,
}

impl Position {
    fn at(runs: &[Run], row: i32, col: usize, inclusive: bool) -> Self {
        if row < 0 {
            return Self {
                run: 0,
                character: 0,
            };
        }
        let row = row as usize;
        let i = runs
            .partition_point(|r| (r.row, r.column) <= (row, col))
            .saturating_sub(1);
        let run = &runs[i];
        let mut x = run.column;
        let mut character = 0;
        for &width in &run.widths {
            let end = x + usize::from(width);
            let beyond = if inclusive { x > col } else { end > col };
            if row == run.row && (width == 0 || beyond) {
                break;
            }
            x = end;
            character += 1;
        }
        Self { run: i, character }
    }

    fn accesskit(self, ids: &[NodeId]) -> TextPosition {
        TextPosition {
            node: ids[self.run],
            character_index: self.character,
        }
    }

    fn byte(self, runs: &[Run]) -> usize {
        runs[self.run].lengths[..self.character]
            .iter()
            .map(|&len| usize::from(len))
            .sum()
    }
}

impl Snapshot {
    fn document_row(&self, p: Point) -> i32 {
        p.line.0
            + self
                .document
                .as_ref()
                .map_or(self.offset, |doc| doc.history) as i32
    }

    fn document_height(&self) -> i32 {
        (self.document.as_ref().map_or(0, |doc| doc.history) + self.size.rows) as i32
    }

    fn selection_span(&self, runs: &[Run]) -> Option<Range<Position>> {
        let range = self.selection?;
        let first = self.document_row(range.start);
        let last = self.document_row(range.end);
        if last < 0 || first >= self.document_height() || (range.is_block && first != last) {
            return None;
        }
        let start = Position::at(runs, first, range.start.column.0, false);
        let mut end = Position::at(runs, last, range.end.column.0, true);
        if self.line_selection && runs[end.run].widths.get(end.character) == Some(&0) {
            end.character += 1;
        }
        Some(start..end)
    }

    pub(super) fn text_selection(&self, runs: &[Run], ids: &[NodeId]) -> Option<TextSelection> {
        if self.selection.is_some() {
            let span = self.selection_span(runs)?;
            let mut anchor = span.start.accesskit(ids);
            let mut focus = span.end.accesskit(ids);
            if self.selection_reversed {
                std::mem::swap(&mut anchor, &mut focus);
            }
            return Some(TextSelection { anchor, focus });
        }
        let row = self.document_row(self.cursor.point);
        if self.cursor.shape == CursorShape::Hidden || !(0..self.document_height()).contains(&row) {
            return None;
        }
        let caret = Position::at(runs, row, self.caret_column, false).accesskit(ids);
        Some(TextSelection {
            anchor: caret,
            focus: caret,
        })
    }

    pub(crate) fn native_selection(&self) -> Option<&NativeSelection> {
        self.selection?;
        self.native_selection
            .get_or_init(|| {
                let runs = self.accessible_runs();
                let span = self.selection_span(&runs)?;
                let start_byte = span.start.byte(&runs);
                let end_byte = span.end.byte(&runs);
                let mut offset = runs[..span.start.run]
                    .iter()
                    .map(|r| r.text.encode_utf16().count())
                    .sum::<usize>();
                offset += runs[span.start.run].text[..start_byte]
                    .encode_utf16()
                    .count();
                let mut text = String::new();
                for i in span.start.run..=span.end.run {
                    let from = if i == span.start.run { start_byte } else { 0 };
                    let to = if i == span.end.run {
                        end_byte
                    } else {
                        runs[i].text.len()
                    };
                    text.push_str(&runs[i].text[from..to]);
                }
                let range = offset..offset + text.encode_utf16().count();
                Some(NativeSelection { range, text })
            })
            .as_ref()
    }
}
