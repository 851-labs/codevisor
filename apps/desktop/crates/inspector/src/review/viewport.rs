mod reading;

use super::files::Prepared;
use super::snapshot::Page;
use crate::git::Change;
use gpui::{Context, SharedString};
use gpui_component::diff::{DiffLinePosition, DiffLineRange, DiffSide, DiffState};
pub(super) use reading::{CONTEXT, MIN_FOLD, Reading, STEP};

#[derive(Default)]
pub(super) struct Viewport {
    top: Option<DiffLinePosition>,
    header: Option<SharedString>,
    selected: Option<DiffLineRange>,
}

fn prefer(
    prepared: &Prepared,
    original: Option<DiffLinePosition>,
    modified: Option<DiffLinePosition>,
) -> Option<DiffLinePosition> {
    if let (Some(old), Some(new)) = (&original, &modified)
        && old.path() == new.path()
        && let Some((edit, _)) = prepared.find(old.path()).and_then(|file| file.edit_at(old))
        && !matches!(edit, similar::DiffOp::Equal { .. })
        && new.line() <= edit.new_range().start + 1
    {
        return original;
    }
    modified.or(original)
}

fn top_line(state: &DiffState, prepared: &Prepared) -> Option<DiffLinePosition> {
    prefer(
        prepared,
        state.top_visible_line(DiffSide::Original),
        state.top_visible_line(DiffSide::Modified),
    )
}

impl Viewport {
    pub fn capture(previous: &Page, next: &Page, state: &DiffState, reading: &mut Reading) -> Self {
        if !previous.same_view(next) {
            *reading = Reading::default();
            return Self::default();
        }
        let top = reading.anchor(top_line(state, &previous.prepared));
        reading.refresh(previous, next);
        Self::between(previous, next, top, state.selected_lines())
    }

    fn between(
        previous: &Page,
        next: &Page,
        top: Option<DiffLinePosition>,
        selected: Option<DiffLineRange>,
    ) -> Self {
        if !previous.same_view(next) {
            return Self::default();
        }
        let mut position = Self {
            selected: selected.and_then(|range| {
                let old = previous.source(range.path())?;
                let new = next.source(range.path())?;
                selection(old, new, range)
            }),
            ..Self::default()
        };
        if let Some(anchor) = top {
            let path = anchor.path();
            if let Some(new) = next.source(path) {
                position.header = Some(path.clone());
                position.top = previous
                    .source(path)
                    .and_then(|old| relocate(old, new, &anchor));
            } else if let Some(index) = previous.prepared.index(path) {
                let files = &previous.prepared.files;
                position.header = files[index + 1..]
                    .iter()
                    .chain(files[..index].iter().rev())
                    .map(|file| file.diff.path())
                    .find(|path| next.prepared.find(path).is_some())
                    .cloned();
            }
        }
        position
    }

    pub fn restore(
        self,
        state: &mut DiffState,
        reading: &mut Reading,
        cx: &mut Context<DiffState>,
    ) {
        if self.header.is_some() {
            for position in &reading.revealed {
                if !state.is_file_collapsed(position.path()) {
                    state.scroll_to_line(position.clone(), cx);
                }
            }
        }
        let selection = self
            .selected
            .filter(|range| !state.is_file_collapsed(range.path()));
        if let Some(range) = &selection
            && self.header.is_some()
        {
            let start = DiffLinePosition::new(range.path().clone(), range.side(), range.start());
            let end = DiffLinePosition::new(range.path().clone(), range.end_side(), range.end());
            if end != start {
                state.scroll_to_line(end, cx);
            }
            state.scroll_to_line(start, cx);
        }
        if let Some(top) = self.top
            && top.line() > 1
            && !state.is_file_collapsed(top.path())
            && state.has_line(&top)
        {
            reading.pending = Some(top.clone());
            state.scroll_to_line(top, cx);
        } else if let Some(header) = self.header {
            state.scroll_to_file(&header, cx);
        }
        state.set_selected_lines(selection, cx);
    }
}

fn selection(old: &Change, new: &Change, range: DiffLineRange) -> Option<DiffLineRange> {
    if old == new {
        return Some(range);
    }
    if range.side() != range.end_side() || old.old_path != new.old_path {
        return None;
    }
    let (start, end) = remap(
        old.source(range.side())?,
        new.source(range.side())?,
        range.start(),
        range.end(),
    )?;
    Some(DiffLineRange::new(
        range.path().clone(),
        range.side(),
        start,
        end,
    ))
}

fn relocate(old: &Change, new: &Change, anchor: &DiffLinePosition) -> Option<DiffLinePosition> {
    if old == new {
        return Some(anchor.clone());
    }
    let text = new.source(anchor.side())?;
    let before = old.source(anchor.side())?;
    let line = remap(before, text, anchor.line(), anchor.line())
        .map(|(line, _)| line)
        .unwrap_or_else(|| anchor.line().min(text.lines().count()));
    (line > 0).then(|| DiffLinePosition::new(anchor.path().clone(), anchor.side(), line))
}

fn remap(before: &str, after: &str, start: usize, end: usize) -> Option<(usize, usize)> {
    let prefix = before
        .lines()
        .zip(after.lines())
        .take_while(|(a, b)| a == b)
        .count();
    if start.max(end) <= prefix {
        return Some((start, end));
    }
    let old_len = before.lines().count();
    let new_len = after.lines().count();
    if start.max(end) > old_len {
        return None;
    }
    let suffix = before
        .lines()
        .rev()
        .zip(after.lines().rev())
        .take(old_len.min(new_len) - prefix)
        .take_while(|(a, b)| a == b)
        .count();
    if start.min(end) <= old_len - suffix {
        return None;
    }
    Some((new_len - (old_len - start), new_len - (old_len - end)))
}

#[cfg(test)]
mod tests;
