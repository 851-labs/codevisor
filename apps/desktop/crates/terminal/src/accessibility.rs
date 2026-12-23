//! Expose actual terminal output, independently of the IME and speculative local echo.
mod document;

use alacritty_terminal::{
    grid::Scroll,
    index::Point,
    term::cell::{Cell, Flags},
    vte::ansi::CursorShape,
};
use gpui::{
    AccessibleAction, Context, Div, Role, Stateful, Window,
    accesskit::{Node, NodeId, Rect, TextDirection, TextPosition, TextSelection},
    prelude::*,
};
use std::borrow::Cow;

pub(crate) use document::{Cache, Document};

use crate::{
    TerminalPane,
    engine::Command,
    paint::{self, Geometry},
    screen::{Local, Snapshot},
};

impl TerminalPane {
    pub(super) fn set_accessibility_active(&mut self, active: bool) {
        if self.accessibility_active != active {
            self.accessibility_active = active;
            self.command(Command::Accessibility(active));
        }
    }

    pub(super) fn accessible(
        &mut self,
        pane: Stateful<Div>,
        window: &Window,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        self.set_accessibility_active(window.is_a11y_active());
        let focus = cx.entity();
        let screen = self.screen.clone();
        let geometry = self.geometry;
        let scale = window.scale_factor();
        let family = paint::font_family(cx);
        let read_only = !self.writable();
        let mut pane = pane
            .role(Role::MultilineTextInput)
            .aria_label("Terminal")
            .aria_description("Terminal content area")
            .on_a11y_action(AccessibleAction::Focus, move |_, window, cx| {
                focus.update(cx, |pane, cx| pane.focus(window, cx));
            })
            .a11y_synthetic_children(move |builder| {
                if read_only {
                    builder.parent_node().set_read_only();
                }
                let Some(screen) = screen else { return };
                let runs = screen.accessible_runs();
                let first = screen.first_visible_row();
                let visible = first..first + screen.size.rows;
                let mut geometry = geometry;
                geometry.bounds.origin.y -= geometry.height * first as f32;
                let ids: Vec<_> = runs
                    .iter()
                    .map(|r| builder.synthetic_node_id(("terminal", r.row, r.column)))
                    .collect();
                let text: String = runs.iter().map(|run| run.text.as_str()).collect();
                builder.parent_node().set_value(text);
                if let Some(selection) = screen.text_selection(&runs, &ids) {
                    builder.parent_node().set_text_selection(selection);
                }
                for (i, run) in runs.iter().enumerate() {
                    let mut node = run.node(geometry, scale, &family, visible.contains(&run.row));
                    if i > 0 && runs[i - 1].row == run.row {
                        node.set_previous_on_line(ids[i - 1]);
                    }
                    if runs.get(i + 1).is_some_and(|next| next.row == run.row) {
                        node.set_next_on_line(ids[i + 1]);
                    }
                    builder.push_child(ids[i], node);
                }
            });
        for (action, direction) in [
            (AccessibleAction::ScrollUp, Scroll::PageUp),
            (AccessibleAction::ScrollDown, Scroll::PageDown),
        ] {
            let entity = cx.entity();
            pane = pane.on_a11y_action(action, move |_, _, cx| {
                entity
                    .read(cx)
                    .command(Command::Local(Local::Scroll(direction)));
            });
        }
        pane
    }
}

#[derive(Default, Clone)]
struct Run {
    row: usize,
    column: usize,
    text: String,
    lengths: Vec<u8>,
    widths: Vec<u8>,
    words: Vec<u8>,
}

impl Run {
    fn add(&mut self, c: char, combining: &[char], width: u8) {
        let start = self.text.len();
        self.text.push(c);
        for &mark in combining {
            if self.text.len() - start + mark.len_utf8() > u8::MAX as usize {
                break;
            }
            self.text.push(mark);
        }
        self.lengths.push((self.text.len() - start) as u8);
        self.widths.push(width);
    }

    fn node(&self, geometry: Geometry, scale: f32, family: &str, visible: bool) -> Node {
        let mut node = Node::new(Role::TextRun);
        node.set_text_direction(TextDirection::LeftToRight);
        node.set_value(self.text.as_str());
        node.set_character_lengths(self.lengths.as_slice());
        node.set_word_starts(self.words.as_slice());
        node.set_font_family(family);
        node.set_font_size(f32::from(geometry.font_size) * scale);
        if !visible {
            // Keep offscreen text navigable without assigning it hit targets.
            return node;
        }
        let mut positions = Vec::with_capacity(self.widths.len());
        let mut widths = Vec::with_capacity(self.widths.len());
        let mut col = 0;
        let advance = f32::from(geometry.width) * scale;
        for &width in &self.widths {
            positions.push(col as f32 * advance);
            widths.push(f32::from(width) * advance);
            col += usize::from(width);
        }
        let rect = geometry.rect(self.column, self.row, col.max(1));
        let physical = |px| f64::from(f32::from(px) * scale);
        node.set_bounds(Rect::new(
            physical(rect.left()),
            physical(rect.top()),
            physical(rect.right()),
            physical(rect.bottom()),
        ));
        node.set_character_positions(positions.as_slice());
        node.set_character_widths(widths.as_slice());
        node
    }
}

fn visible_text(cell: &Cell) -> bool {
    !cell.flags.contains(Flags::HIDDEN) && (cell.c != ' ' || cell.zerowidth().is_some())
}

fn text_runs<'a>(
    rows: impl DoubleEndedIterator<Item = &'a [Cell]> + ExactSizeIterator + Clone,
    cursor_row: usize,
    cursor_col: usize,
) -> Vec<Run> {
    let last_text = rows
        .clone()
        .rposition(|cells| cells.iter().any(visible_text))
        .unwrap_or(0);
    let last = if cursor_row < rows.len() {
        last_text.max(cursor_row)
    } else {
        last_text
    };
    let mut runs = Vec::with_capacity(last + 1);
    let mut in_word = false;
    for (row, cells) in rows.take(last + 1).enumerate() {
        let cols = cells.len();
        let wrapped = cells[cols - 1].flags.contains(Flags::WRAPLINE);
        let mut len = if wrapped {
            cols
        } else {
            cells.iter().rposition(visible_text).map_or(0, |i| i + 1)
        };
        if row == cursor_row {
            len = len.max(cursor_col);
        }
        let mut run = Run {
            row,
            ..Run::default()
        };
        for (column, cell) in cells[..len].iter().enumerate() {
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                continue;
            }
            // AccessKit encodes word starts as byte-sized indices into each run.
            if run.widths.len() == u8::MAX as usize {
                runs.push(run);
                run = Run {
                    row,
                    column,
                    ..Run::default()
                };
            }
            let (c, marks) = if cell.flags.contains(Flags::HIDDEN) || cell.c.is_control() {
                (' ', &[][..])
            } else {
                (cell.c, cell.zerowidth().unwrap_or_default())
            };
            if !in_word && !c.is_whitespace() {
                run.words.push(run.widths.len() as u8);
            }
            in_word = !c.is_whitespace();
            run.add(
                c,
                marks,
                if cell.flags.contains(Flags::WIDE_CHAR) {
                    2
                } else {
                    1
                },
            );
        }
        if !wrapped && row < last {
            run.add('\n', &[], 0);
            in_word = false;
        }
        runs.push(run);
    }
    runs
}

impl Snapshot {
    fn first_visible_row(&self) -> usize {
        self.document
            .as_ref()
            .map_or(0, |doc| doc.history.saturating_sub(self.offset))
    }

    fn accessible_runs(&self) -> Cow<'_, [Run]> {
        if let Some(doc) = &self.document {
            return Cow::Borrowed(&doc.runs);
        }
        Cow::Owned(text_runs(
            self.cells.chunks_exact(self.size.cols),
            (self.cursor.point.line.0 + self.offset as i32) as usize,
            self.cursor.point.column.0,
        ))
    }

    fn text_selection(&self, runs: &[Run], ids: &[NodeId]) -> Option<TextSelection> {
        let offset = self
            .document
            .as_ref()
            .map_or(self.offset, |doc| doc.history);
        let height = self.document.as_ref().map_or(0, |doc| doc.history) + self.size.rows;
        let row = |p: Point| p.line.0 + offset as i32;
        let position = |p: Point, inclusive_end: bool| {
            let (row, col) = if row(p) < 0 {
                (0, 0)
            } else {
                (row(p) as usize, p.column.0)
            };
            let i = runs
                .partition_point(|r| (r.row, r.column) <= (row, col))
                .saturating_sub(1);
            let run = &runs[i];
            let mut x = run.column;
            let mut character_index = 0;
            for &width in &run.widths {
                let end = x + usize::from(width);
                if row == run.row
                    && (width == 0 || (if inclusive_end { x > col } else { end > col }))
                {
                    break;
                }
                x = end;
                character_index += 1;
            }
            TextPosition {
                node: ids[i],
                character_index,
            }
        };
        if let Some(range) = self.selection {
            // AccessKit can represent only a single contiguous range.
            if row(range.end) < 0
                || row(range.start) >= height as i32
                || (range.is_block && range.start.line != range.end.line)
            {
                return None;
            }
            let start = position(range.start, false);
            let end = position(range.end, true);
            return Some(if self.selection_reversed {
                TextSelection {
                    anchor: end,
                    focus: start,
                }
            } else {
                TextSelection {
                    anchor: start,
                    focus: end,
                }
            });
        }
        if self.cursor.shape == CursorShape::Hidden || row(self.cursor.point) >= height as i32 {
            return None;
        }
        let caret = position(self.cursor.point, false);
        Some(TextSelection {
            anchor: caret,
            focus: caret,
        })
    }
}

#[cfg(test)]
mod tests;
