use crate::paths;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub entries: Vec<Entry>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub skipped_directories: usize,
}

#[derive(Deserialize, Debug)]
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
    pub searching: bool,
}

impl Model {
    pub fn new(root: String) -> Self {
        Self {
            root,
            ..Default::default()
        }
    }

    pub fn list(&mut self, folder: String, listing: Listing) {
        let children = listing
            .entries
            .into_iter()
            .filter(|entry| entry.name != ".git")
            .map(Arc::new)
            .collect();
        self.folders.insert(folder, children);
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
    }

    pub fn search(&mut self, results: Option<Vec<Entry>>) {
        self.searching = results.is_some();
        self.clear_selection();
        if let Some(results) = results {
            self.rows = results
                .into_iter()
                .filter(|e| {
                    !paths::relative(&self.root, &e.path)
                        .split('/')
                        .any(|p| p == ".git")
                })
                .map(|e| Row {
                    entry: Arc::new(e),
                    depth: 0,
                })
                .collect();
        } else {
            self.rebuild();
        }
    }

    pub fn invalidate(&mut self, removed: &str) {
        let inside = |path: &str| {
            path == removed
                || path
                    .strip_prefix(removed)
                    .is_some_and(|rest| rest.starts_with(['/', '\\']))
        };
        self.open.retain(|path| !inside(path));
        self.folders.retain(|path, _| !inside(path));
    }

    pub fn clear_selection(&mut self) {
        self.cursor = None;
        self.anchor = None;
        self.selection.clear();
    }

    fn prune_selection(&mut self) {
        if self.selection.is_empty() {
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

    pub fn position(&self) -> Option<usize> {
        self.index(self.cursor.as_deref()?)
    }

    pub fn select(&mut self, index: usize, extend: bool, toggle: bool) {
        let Some(row) = self.rows.get(index) else {
            return;
        };
        let target = row.entry.path.clone();
        if extend && let Some(anchor) = self.anchor.as_ref().and_then(|path| self.index(path)) {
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

    pub fn targets(&self, path: &str) -> Vec<String> {
        if !self.selection.contains(path) {
            return vec![path.into()];
        }
        let mut result = Vec::new();
        let mut skip_children = None;
        for row in &self.rows {
            if skip_children.is_some_and(|depth| depth < row.depth) {
                continue;
            }
            skip_children = None;
            if self.selection.contains(&row.entry.path) {
                skip_children = Some(row.depth);
                result.push(row.entry.path.clone());
            }
        }
        result
    }

    pub fn find(&self, prefix: &str) -> Option<usize> {
        let start = self.position().map_or(0, |n| n + 1);
        (start..self.rows.len())
            .chain(0..start)
            .find(|&n| self.rows[n].entry.name.to_lowercase().starts_with(prefix))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn listing(json: &str) -> Listing {
        serde_json::from_str(json).unwrap()
    }
    fn tree() -> Model {
        let mut tree = Model::new("/repo".into());
        tree.list(
            "/repo".into(),
            listing(
                r#"{"entries":[
            {"name":".git","path":"/repo/.git","isDirectory":true},
            {"name":"src","path":"/repo/src","isDirectory":true},
            {"name":".env","path":"/repo/.env","isDirectory":false}
        ]}"#,
            ),
        );
        tree.open.insert("/repo/src".into());
        tree.list(
            "/repo/src".into(),
            listing(
                r#"{"entries":[{"name":"lib.rs","path":"/repo/src/lib.rs","isDirectory":false}]}"#,
            ),
        );
        tree
    }
    #[test]
    fn expansion_and_search_preserve_order_and_hide_git() {
        let mut tree = tree();
        assert_eq!(
            tree.rows
                .iter()
                .map(|r| (r.entry.name.as_str(), r.depth))
                .collect::<Vec<_>>(),
            [("src", 0), ("lib.rs", 1), (".env", 0)]
        );
        tree.search(Some(vec![]));
        assert!(tree.rows.is_empty());
        tree.search(None);
        assert_eq!(tree.find("lib"), Some(1));
        tree.select(1, false, false);
        tree.open.clear();
        tree.rebuild();
        assert!(tree.selection.is_empty());
        assert_eq!(tree.rows.len(), 2);
    }
    #[test]
    fn range_selection_and_delete_do_not_duplicate_descendants() {
        let mut tree = tree();
        tree.select(2, false, false);
        tree.select(0, true, false);
        assert_eq!(tree.selection.len(), 3);
        assert_eq!(tree.targets("/repo/src"), ["/repo/src", "/repo/.env"]);
        tree.select(0, false, true);
        assert_eq!(
            tree.targets("/repo/.env"),
            ["/repo/src/lib.rs", "/repo/.env"]
        );
        tree.invalidate("/repo/src");
        assert!(!tree.open.contains("/repo/src"));
    }
}
