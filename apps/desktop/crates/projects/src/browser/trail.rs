use gpui::{ScrollHandle, ScrollStrategy, UniformListScrollHandle};

use super::directory::Directory;
use crate::paths::same_folder;

#[derive(Default)]
pub(super) struct Trail {
    created: Option<String>,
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
        let selected = next.and_then(|path| {
            listing
                .entries
                .iter()
                .position(|e| same_folder(&e.path, path))
        });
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
    pub fn directory(&self) -> Option<&Directory> {
        self.columns
            .last()
            .filter(|c| c.selected.is_none() && self.created.is_none())
            .map(|c| &c.listing)
    }

    pub fn path(&self) -> Option<&str> {
        if let Some(path) = &self.created {
            return Some(path);
        }
        let last = self.columns.last()?;
        match last.selected {
            Some(i) => Some(&last.listing.entries.get(i)?.path),
            None => Some(&last.listing.path),
        }
    }

    pub fn replace(&mut self, directories: Vec<Directory>) {
        self.created = None;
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

    pub fn select_created(&mut self, path: String, refreshed_parent: Option<Directory>) {
        let Some(parent) = self.columns.last_mut() else {
            return;
        };
        if let Some(listing) =
            refreshed_parent.filter(|p| same_folder(&p.path, &parent.listing.path))
        {
            *parent = Column::new(listing, Some(&path));
        }
        self.created = Some(path);
        self.active = self.columns.len() - 1;
        self.scroll.scroll_to_item(self.columns.len());
    }

    pub fn chosen(&self) -> Option<&str> {
        self.created
            .as_deref()
            .or_else(|| self.directory().map(|d| d.path.as_str()))
    }

    pub fn reload_paths(&self) -> Vec<String> {
        let mut paths: Vec<_> = self
            .columns
            .iter()
            .map(|col| col.listing.path.clone())
            .collect();
        if self.directory().is_none()
            && let Some(path) = self.path()
        {
            paths.push(path.to_owned());
        }
        paths
    }

    pub fn select(&mut self, column: usize, index: usize) -> Option<String> {
        let child = self.columns.get(column + 1);
        let col = self.columns.get(column)?;
        let path = &col.listing.entries.get(index)?.path;
        self.active = column;
        if col.selected == Some(index)
            && child.is_some_and(|child| same_folder(&child.listing.path, path))
        {
            self.scroll.scroll_to_item(column);
            return None;
        }
        let path = path.clone();
        self.created = None;
        let col = self.columns.get_mut(column)?;
        col.selected = Some(index);
        col.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        self.columns.truncate(column + 1);
        self.scroll.scroll_to_item(column + 1);
        Some(path)
    }

    pub fn append(&mut self, requested: &str, listing: Directory) -> bool {
        if self.directory().is_some()
            || self.path() != Some(requested)
            || !same_folder(requested, &listing.path)
        {
            return false;
        }
        if self.created.take().is_some() {
            self.active = self.columns.len();
        }
        self.columns.push(Column::new(listing, None));
        self.scroll.scroll_to_item(self.columns.len() - 1);
        true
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
    fn revisiting_an_open_column_keeps_the_selected_descendant_across_path_styles() {
        let mut trail = Trail::default();
        trail.replace(vec![
            folder("D:/src", &["site"]),
            folder(r"d:\src\Site", &["docs"]),
            folder(r"d:\src\site\docs", &[]),
        ]);
        assert!(trail.select(0, 0).is_none());
        assert_eq!(trail.active, 0);
        assert!(trail.move_selection("right").is_none());
        assert_eq!(trail.active, 1);
        assert_eq!(trail.directory().unwrap().path, r"d:\src\site\docs");
    }

    #[test]
    fn failed_listings_can_be_retried_without_accepting_an_unrelated_child() {
        let mut trail = Trail::default();
        trail.replace(vec![folder("/src", &["a"])]);
        let path = trail.select(0, 0).unwrap();
        trail.append(&path, folder("/src/b", &[]));
        assert!(trail.directory().is_none());
        assert_eq!(trail.select(0, 0), Some(path.clone()));
        trail.append(&path, folder(&path, &[]));
        assert_eq!(trail.directory().unwrap().path, path);
    }

    #[test]
    fn mismatched_created_child_never_selects_the_parent_or_an_unrelated_folder() {
        let mut trail = Trail::default();
        trail.replace(vec![folder("/src", &["old"])]);
        trail.select_created("/src/new".into(), Some(folder("/src", &["old", "new"])));
        for path in ["/src/old", "/src"] {
            assert!(!trail.append("/src/new", folder(path, &[])));
            assert_eq!(trail.chosen(), Some("/src/new"));
            assert!(trail.directory().is_none());
        }
    }

    #[test]
    fn confirmed_creation_survives_failed_hidden_or_redirected_parent_and_child_reads() {
        for parent in [
            None,
            Some(folder("/src", &["other"])),
            Some(folder("/elsewhere", &["other"])),
        ] {
            let mut trail = Trail::default();
            trail.replace(vec![folder("/src", &["other"])]);
            trail.select_created("/src/.new".into(), parent);
            assert_eq!(trail.chosen(), Some("/src/.new"));
            assert_eq!(trail.reload_paths(), ["/src", "/src/.new"]);
            assert!(trail.directory().is_none());
            assert!(trail.append("/src/.new", folder("/src/.new", &[])));
            assert_eq!(trail.directory().unwrap().path, "/src/.new");
            assert_eq!(trail.chosen(), Some("/src/.new"));
            assert_eq!(trail.active, 1);
        }
    }

    #[test]
    fn navigating_away_from_a_created_child_clears_the_confirmed_path() {
        let mut trail = Trail::default();
        trail.replace(vec![folder("/src", &["old"])]);
        trail.select_created("/src/new".into(), None);
        assert_eq!(trail.select(0, 0).as_deref(), Some("/src/old"));
        assert!(!trail.append("/src/new", folder("/src/new", &[])));
        assert_eq!(trail.path(), Some("/src/old"));
        assert_eq!(trail.chosen(), None);
        trail.append("/src/old", folder("/src/old", &[]));
        assert_eq!(trail.chosen(), Some("/src/old"));
        trail.select_created("/src/old/next".into(), None);
        trail.replace(vec![folder("/src/elsewhere", &[])]);
        assert_eq!(trail.chosen(), Some("/src/elsewhere"));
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
