use super::Events;
use alacritty_terminal::{
    Term,
    grid::{Dimensions, Grid},
    index::Line,
    term::{
        TermDamage,
        cell::{Cell, Flags},
    },
};
use std::{
    ops::{Index, Range},
    sync::Arc,
};

type Row = Arc<[Cell]>;

#[derive(Clone, Default)]
pub(crate) struct Cells {
    cols: usize,
    lines: Arc<[Row]>,
}

impl Cells {
    pub fn len(&self) -> usize {
        self.lines.len() * self.cols
    }

    pub fn get(&self, index: usize) -> Option<&Cell> {
        (index < self.len()).then(|| &self[index])
    }

    pub fn rows(&self) -> impl DoubleEndedIterator<Item = &[Cell]> + ExactSizeIterator + Clone {
        self.lines.iter().map(AsRef::as_ref)
    }

    pub fn range(
        &self,
        range: Range<usize>,
    ) -> impl DoubleEndedIterator<Item = &Cell> + ExactSizeIterator + Clone {
        range.map(|i| &self[i])
    }

    #[cfg(test)]
    pub fn iter(&self) -> impl Iterator<Item = &Cell> {
        self.rows().flatten()
    }
}

impl Index<usize> for Cells {
    type Output = Cell;

    fn index(&self, index: usize) -> &Cell {
        &self.lines[index / self.cols][index % self.cols]
    }
}

#[derive(Default)]
pub(super) struct Frames {
    cells: Cells,
    offset: usize,
    top: usize,
    dirty: Vec<usize>,
}

impl Frames {
    pub(super) fn capture(&mut self, term: &mut Term<Events>, top: usize) -> Cells {
        let partial = self.collect_damage(term, top);
        term.reset_damage();
        let grid = term.grid();
        if partial {
            for &row in &self.dirty {
                let source = visible_line(grid, row);
                if self.cells.lines[row].as_ref() != source {
                    Arc::make_mut(&mut self.cells.lines)[row] = Row::from(source);
                }
            }
        } else {
            self.rebuild(grid, top);
        }
        self.cells.clone()
    }

    fn collect_damage(&mut self, term: &mut Term<Events>, top: usize) -> bool {
        let same_view = self.cells.cols == term.columns()
            && self.cells.lines.len() == term.screen_lines()
            && self.top == top
            && self.offset == term.grid().display_offset();
        self.dirty.clear();
        let TermDamage::Partial(changes) = term.damage() else {
            return false;
        };
        if !same_view {
            return false;
        }
        for change in changes {
            self.check_wrapped_spacer(change.line);
            self.dirty.push(change.line);
        }
        if self.offset > 0 {
            self.check_wrapped_spacer(self.cells.lines.len());
        }
        true
    }

    fn check_wrapped_spacer(&mut self, line: usize) {
        if line > 0
            && self.dirty.last() != Some(&(line - 1))
            && self.cells.lines[line - 1]
                .last()
                .is_some_and(|cell| cell.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER))
        {
            self.dirty.push(line - 1);
        }
    }

    fn rebuild(&mut self, grid: &Grid<Cell>, top: usize) {
        let lines = (0..grid.screen_lines())
            .map(|row| {
                let source = visible_line(grid, row);
                let previous = (top + row)
                    .checked_sub(self.top)
                    .and_then(|index| self.cells.lines.get(index));
                if let Some(previous) = previous
                    && previous.as_ref() == source
                {
                    previous.clone()
                } else {
                    Row::from(source)
                }
            })
            .collect();
        self.cells = Cells {
            cols: grid.columns(),
            lines,
        };
        self.offset = grid.display_offset();
        self.top = top;
    }
}

fn visible_line(grid: &Grid<Cell>, row: usize) -> &[Cell] {
    &grid[Line(row as i32 - grid.display_offset() as i32)][..]
}

#[cfg(test)]
mod tests;
