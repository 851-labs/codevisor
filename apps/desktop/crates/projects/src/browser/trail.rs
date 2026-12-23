use gpui::{ScrollHandle, ScrollStrategy, UniformListScrollHandle};

use super::directory::Directory;

#[derive(Default)]
pub(super) struct Trail {
    pub columns: Vec<Column>,
    pub active: usize,
    pub scroll: ScrollHandle,
}

pub(super) struct Column {
    pub listing: Directory,
    pub selected: Option<usize>,
    pub scroll: UniformListScrollHandle,
}

impl Column {
    fn new(listing: Directory, next: Option<&str>) -> Self {
        let selected = next.and_then(|path| listing.entries.iter().position(|e| e.path == path));
        let scroll = UniformListScrollHandle::new();
        if let Some(index) = selected {
            scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        }
        Self {
            listing,
            selected,
            scroll,
        }
    }
}

impl Trail {
    /// Only a successful listing can be chosen. A highlighted but unreadable
    /// child never falls back to its parent.
    pub fn directory(&self) -> Option<&Directory> {
        self.columns
            .last()
            .filter(|c| c.selected.is_none())
            .map(|c| &c.listing)
    }

    pub fn path(&self) -> Option<&str> {
        let last = self.columns.last()?;
        match last.selected {
            Some(i) => Some(&last.listing.entries.get(i)?.path),
            None => Some(&last.listing.path),
        }
    }

    pub fn replace(&mut self, directories: Vec<Directory>) {
        self.columns.clear();
        let mut iter = directories.into_iter().peekable();
        while let Some(listing) = iter.next() {
            self.columns
                .push(Column::new(listing, iter.peek().map(|d| d.path.as_str())));
        }
        self.active = self.columns.len().saturating_sub(1);
        self.scroll.scroll_to_item(self.active);
    }

    pub fn prepend(&mut self, listing: Directory) {
        let child = self.columns.first().map(|col| col.listing.path.as_str());
        self.columns.insert(0, Column::new(listing, child));
        self.active = 0;
        self.scroll.scroll_to_item(0);
    }

    pub fn reveal(&mut self, parent: Option<Directory>, child: Directory) {
        if let Some(parent) = parent
            && parent.entries.iter().any(|entry| entry.path == child.path)
        {
            self.columns.pop();
            self.columns.push(Column::new(parent, Some(&child.path)));
        } else {
            // A newly created dot-folder need not appear in its parent's listing.
            self.columns.clear();
        }
        self.columns.push(Column::new(child, None));
        self.active = self.columns.len() - 1;
        self.scroll.scroll_to_item(self.active);
    }

    pub fn select(&mut self, column: usize, index: usize) -> Option<String> {
        let col = self.columns.get_mut(column)?;
        let path = col.listing.entries.get(index)?.path.clone();
        self.active = column;
        col.selected = Some(index);
        col.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        self.columns.truncate(column + 1);
        self.scroll.scroll_to_item(column + 1);
        Some(path)
    }

    pub fn append(&mut self, requested: &str, listing: Directory) {
        if self.path() != Some(requested) {
            return;
        }
        self.columns.push(Column::new(listing, None));
        self.scroll.scroll_to_item(self.columns.len() - 1);
    }

    pub fn move_selection(&mut self, direction: &str) -> Option<String> {
        match direction {
            "left" => {
                self.active = self.active.saturating_sub(1);
                self.scroll.scroll_to_item(self.active);
                return None;
            }
            "right" => {
                let next = self.columns.get(self.active + 1)?;
                if next.listing.entries.is_empty() {
                    return None;
                }
                self.active += 1;
                self.scroll.scroll_to_item(self.active);
                if next.selected.is_some() {
                    return None;
                }
            }
            _ => {}
        }

        let column = self.columns.get(self.active)?;
        let last = column.listing.entries.len().checked_sub(1)?;
        let index = match (direction, column.selected) {
            ("up", Some(i)) => i.saturating_sub(1),
            ("down", Some(i)) => (i + 1).min(last),
            ("up", None) => last,
            _ => 0,
        };
        if column.selected == Some(index) {
            return None;
        }
        self.select(self.active, index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::directory::Entry;

    fn folder(path: &str, children: &[&str]) -> Directory {
        Directory {
            path: path.into(),
            parent: None,
            entries: children
                .iter()
                .map(|child| Entry {
                    name: (*child).into(),
                    path: format!("{path}/{child}"),
                    is_git_repo: true,
                })
                .collect(),
        }
    }

    #[test]
    fn navigating_away_from_a_pending_child_cannot_register_the_wrong_folder() {
        let mut trail = Trail::default();
        trail.replace(vec![folder("/src", &["old", "new"])]);
        let old = trail.move_selection("down").unwrap();
        let new = trail.move_selection("down").unwrap();
        trail.append(&old, folder(&old, &[]));
        assert!(trail.directory().is_none());
        trail.append(&new, folder(&new, &["site"]));
        assert_eq!(trail.directory().unwrap().path, "/src/new");
        assert_eq!(
            trail.move_selection("right").as_deref(),
            Some("/src/new/site")
        );
        trail.append("/src/new/site", folder("/src/new/site", &[]));
        trail.move_selection("left");
        trail.select(0, 0);
        assert!(trail.directory().is_none());
        assert_eq!(trail.path(), Some("/src/old"));
    }
}
