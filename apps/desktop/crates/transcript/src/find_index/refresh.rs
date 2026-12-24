use super::{Index, Matches, Results};
use crate::Line;

impl Index {
    pub(crate) fn for_refresh(&self, keep: usize) -> Self {
        if keep == 0 {
            self.clone()
        } else {
            Self::default()
        }
    }
}

impl Matches {
    pub(crate) fn locate(&self, lines: &[Line]) -> Option<usize> {
        if lines
            .get(self.line)
            .is_some_and(|line| line.id() == self.id)
        {
            Some(self.line)
        } else {
            lines.iter().position(|line| line.id() == self.id)
        }
    }
}

impl Results {
    pub(crate) fn replace_suffix(&mut self, keep: usize, suffix: Self) -> bool {
        debug_assert_eq!(self.query, suffix.query);
        let boundary = self.rows.partition_point(|entry| entry.line < keep);
        let count = self
            .rows
            .get(boundary)
            .map_or(self.count, |entry| entry.indices.start);
        let active = if self.active < count {
            Some(self.active)
        } else {
            suffix.preserved_index(self).map(|index| index + count)
        };
        self.rows.truncate(boundary);
        self.rows.extend(suffix.rows.into_iter().map(|mut row| {
            row.line += keep;
            row.indices.start += count;
            row.indices.end += count;
            row
        }));
        self.count = count + suffix.count;
        self.active = active.unwrap_or_else(|| self.active.min(self.count.saturating_sub(1)));
        active.is_some()
    }
}
