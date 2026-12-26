mod search;
mod visible;

use super::scope::{self, Subtrees};
use crate::paths;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub path: Option<String>,
    pub entries: Vec<Entry>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub skipped_directories: usize,
}

#[derive(Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub is_directory: bool,
    #[serde(default)]
    pub is_symbolic_link: bool,
}

impl Entry {
    pub fn directory(&self) -> &str {
        if self.is_directory {
            &self.path
        } else {
            paths::parent(&self.path)
        }
    }

    fn belongs_to(&self, root: &str, nested: bool) -> bool {
        let Some(relative) = scope::relative(root, &self.path) else {
            return false;
        };
        (nested || relative == self.name) && paths::name(&self.path) == self.name
    }

    fn scoped(entries: Vec<Entry>, root: &str, nested: bool) -> impl Iterator<Item = Arc<Entry>> {
        let mut paths = HashSet::with_capacity(entries.len());
        let keep = entries
            .iter()
            .map(|entry| entry.belongs_to(root, nested) && paths.insert(entry.path.as_str()))
            .collect::<Vec<_>>();
        entries
            .into_iter()
            .zip(keep)
            .filter(|(_, keep)| *keep)
            .map(|(entry, _)| Arc::new(entry))
    }
}

pub struct Row {
    pub entry: Arc<Entry>,
    pub depth: usize,
}

#[derive(Default)]
pub struct Model {
    pub root: String,
    pub open: HashSet<String>,
    folders: HashMap<String, Vec<Arc<Entry>>>,
    pub rows: Vec<Row>,
    pub selection: HashSet<String>,
    anchor: Option<String>,
    pub cursor: Option<String>,
    pending: Option<String>,
    pub searching: bool,
    pub search_notice: Option<&'static str>,
    search_folder: Option<search::Folder>,
}

impl Model {
    pub fn new(root: String) -> Self {
        Self {
            root,
            ..Default::default()
        }
    }

    pub fn requested(&self, folder: &str) -> bool {
        folder == self.root || self.open.contains(folder)
    }

    pub fn expand_folder(&mut self, folder: &str) {
        if scope::relative(&self.root, folder).is_some() {
            self.open.insert(folder.to_owned());
        }
    }

    pub fn prepare_refresh(&mut self) {
        self.folders
            .retain(|folder, _| *folder == self.root || self.open.contains(folder));
    }

    pub(super) fn list(&mut self, mut folder: String, listing: Listing) -> Subtrees {
        if !self.requested(&folder) {
            return Subtrees::default();
        }
        if folder == self.root
            && (folder == "~" || folder.starts_with("~/") || folder.starts_with(r"~\"))
            && let Some(resolved) = listing.path
            && (resolved.starts_with('/') || paths::windows(&resolved))
        {
            self.root = resolved.clone();
            folder = resolved;
        }
        let children: Vec<_> = Entry::scoped(listing.entries, &folder, false).collect();
        let removed = if let Some(previous) = self.folders.get(&folder) {
            let current: HashMap<_, _> = children.iter().map(|e| (&e.path, e)).collect();
            let lost = previous.iter().filter(|old| {
                !current.get(&old.path).is_some_and(|new| {
                    old.is_directory == new.is_directory
                        && old.is_symbolic_link == new.is_symbolic_link
                })
            });
            Subtrees::new(lost.map(|entry| entry.path.as_str()))
        } else {
            Subtrees::default()
        };
        self.forget(&removed);
        self.folders.insert(folder, children);
        self.rebuild();
        removed
    }

    pub fn failed(&mut self, folder: &str) {
        if folder == self.root {
            self.folders.clear();
            self.open.clear();
            self.rebuild();
            return;
        }
        let failed = Subtrees::new([folder]);
        self.open.retain(|path| !failed.contains(path));
        self.folders.retain(|path, _| !failed.contains(path));
        self.rebuild();
    }

    pub fn rebuild(&mut self) {
        if self.searching {
            return;
        }
        self.rows.clear();
        let mut pending = Vec::new();
        if let Some(root) = self.folders.get(&self.root) {
            pending.extend(root.iter().rev().map(|entry| (entry, 0)));
        }
        while let Some((entry, depth)) = pending.pop() {
            self.rows.push(Row {
                entry: entry.clone(),
                depth,
            });
            if entry.is_directory
                && self.open.contains(&entry.path)
                && let Some(children) = self.folders.get(&entry.path)
            {
                pending.extend(children.iter().rev().map(|entry| (entry, depth + 1)));
            }
        }
        self.prune_selection();
        self.select_pending();
    }

    pub(super) fn invalidate<'a>(&mut self, paths: impl IntoIterator<Item = &'a str>) -> Subtrees {
        let removed = Subtrees::new(paths);
        self.forget(&removed);
        self.rebuild();
        removed
    }

    pub(super) fn renamed(&mut self, old: &str, new: &str) -> Subtrees {
        if scope::relative(&self.root, new).is_none() {
            return self.invalidate([old]);
        }
        let selected = self
            .single()
            .or(self.pending.as_deref())
            .and_then(|path| paths::renamed(path, old, new));
        let expanded: Vec<_> = self
            .open
            .iter()
            .filter_map(|path| paths::renamed(path, old, new))
            .collect();
        let removed = self.invalidate([old]);
        self.open.extend(expanded);
        if let Some(path) = selected {
            self.select_path(&path);
        }
        removed
    }

    fn forget(&mut self, removed: &Subtrees) {
        if removed.is_empty() {
            return;
        }
        self.retire_search(removed);
        self.open.retain(|path| !removed.contains(path));
        self.folders.retain(|path, entries| {
            entries.retain(|entry| !removed.contains(&entry.path));
            !removed.contains(path)
        });
        self.selection.retain(|path| !removed.contains(path));
        for current in [&mut self.pending, &mut self.cursor, &mut self.anchor] {
            if current
                .as_deref()
                .is_some_and(|path| removed.contains(path))
            {
                *current = None;
            }
        }
        if self.searching {
            self.rows.retain(|row| !removed.contains(&row.entry.path));
        }
    }

    pub fn clear_selection(&mut self) {
        self.pending = None;
        self.reset_selection();
    }

    fn reset_selection(&mut self) {
        self.cursor = None;
        self.anchor = None;
        self.selection.clear();
    }

    fn prune_selection(&mut self) {
        if self.selection.is_empty() && self.cursor.is_none() && self.anchor.is_none() {
            return;
        }
        let visible: HashSet<_> = self
            .rows
            .iter()
            .map(|row| row.entry.path.as_str())
            .collect();
        self.selection
            .retain(|path| visible.contains(path.as_str()));
        if self
            .cursor
            .as_ref()
            .is_some_and(|path| !visible.contains(path.as_str()))
        {
            self.cursor = None;
        }
        if self
            .anchor
            .as_ref()
            .is_some_and(|path| !visible.contains(path.as_str()))
        {
            self.anchor = None;
        }
    }

    pub fn index(&self, path: &str) -> Option<usize> {
        self.rows.iter().position(|row| row.entry.path == path)
    }

    pub fn row_index(&self, entry: &Arc<Entry>) -> Option<usize> {
        self.rows
            .iter()
            .position(|row| Arc::ptr_eq(&row.entry, entry))
    }

    pub fn available(&self, path: &str, directory: bool) -> bool {
        if directory && scope::same_folder(&self.root, path) {
            return true;
        }
        let Some(relative) = scope::relative(&self.root, path) else {
            return false;
        };
        let windows = paths::windows(&self.root);
        let mut folder = &self.root;
        let mut components = relative
            .split(|c| c == '/' || windows && c == '\\')
            .peekable();
        while let Some(name) = components.next() {
            let Some(entries) = self.folders.get(folder) else {
                return true;
            };
            let Some(entry) = entries.iter().find(|entry| {
                entry.name == name || windows && entry.name.eq_ignore_ascii_case(name)
            }) else {
                return false;
            };
            let needs_folder = directory || components.peek().is_some();
            if entry.is_directory != needs_folder || (needs_folder && entry.is_symbolic_link) {
                return false;
            }
            folder = &entry.path;
        }
        true
    }

    pub fn position(&self) -> Option<usize> {
        self.index(self.cursor.as_deref()?)
    }

    pub fn select_path(&mut self, path: &str) {
        self.reset_selection();
        self.pending = Some(path.to_owned());
        self.select_pending();
    }

    fn select_pending(&mut self) {
        let Some(path) = self.pending.as_deref() else {
            return;
        };
        let index = self.index(path).or_else(|| {
            if !paths::windows(&self.root) {
                return None;
            }
            self.rows
                .iter()
                .position(|row| paths::same_windows_path(&row.entry.path, path))
        });
        if let Some(index) = index {
            self.select(index, false, false);
        }
    }

    pub fn select(&mut self, index: usize, extend: bool, toggle: bool) {
        let Some(row) = self.rows.get(index) else {
            return;
        };
        let target = row.entry.path.clone();
        self.pending = None;
        if extend
            && !toggle
            && let Some(anchor) = self.anchor.as_ref().and_then(|path| self.index(path))
        {
            self.selection = self.rows[index.min(anchor)..=index.max(anchor)]
                .iter()
                .map(|row| row.entry.path.clone())
                .collect();
        } else {
            if !toggle {
                self.selection.clear();
            }
            if !self.selection.insert(target.clone()) {
                self.selection.remove(&target);
            }
            self.anchor = Some(target.clone());
        }
        self.cursor = Some(target);
    }

    pub fn select_all(&mut self) {
        if !self.rows.is_empty() {
            self.select(0, false, false);
            self.select(self.rows.len() - 1, true, false);
        }
    }

    pub fn single(&self) -> Option<&str> {
        if self.selection.len() == 1 {
            return self.selection.iter().next().map(String::as_str);
        }
        None
    }

    pub fn selected_paths(&self) -> Vec<&str> {
        self.rows
            .iter()
            .filter(|row| self.selection.contains(&row.entry.path))
            .map(|row| row.entry.path.as_str())
            .collect()
    }

    pub fn select_context(&mut self, index: usize) {
        if let Some(row) = self.rows.get(index)
            && !self.selection.contains(&row.entry.path)
        {
            self.select(index, false, false);
        }
    }

    pub fn matches_selection(&self, entries: &[Arc<Entry>]) -> bool {
        let selected = self.selected_roots();
        selected.len() == entries.len()
            && selected
                .iter()
                .zip(entries)
                .all(|(row, entry)| Arc::ptr_eq(row, entry))
    }

    pub fn selected_roots(&self) -> Vec<Arc<Entry>> {
        let mut result = Vec::new();
        let mut skip_children = None;
        for row in &self.rows {
            if skip_children.is_some_and(|depth| depth < row.depth) {
                continue;
            }
            skip_children = None;
            if self.selection.contains(&row.entry.path) {
                skip_children = Some(row.depth);
                result.push(row.entry.clone());
            }
        }
        result
    }

    pub fn find(&self, prefix: &str) -> Option<usize> {
        self.rows
            .iter()
            .position(|row| row.entry.name.to_lowercase().starts_with(prefix))
    }
}

#[cfg(test)]
mod tests;
