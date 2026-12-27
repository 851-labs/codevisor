use super::{Listing, Model, Subtrees, paths, scope};
use std::{collections::HashSet, ops::Range};

impl Model {
    pub(in crate::tree) fn root_ready(
        &self,
        loading: bool,
        error: Option<&str>,
    ) -> anyhow::Result<bool> {
        anyhow::ensure!(
            !self.root.is_empty(),
            "The Files inspector needs a workspace folder."
        );
        anyhow::ensure!(error.is_none(), "Could not load the Files tree.");
        if loading {
            return Ok(false);
        }
        anyhow::ensure!(
            self.loaded_folder(&self.root),
            "The Files tree has no root listing."
        );
        Ok(true)
    }

    fn loaded_folder(&self, mut path: &str) -> bool {
        if self.searching || self.root.is_empty() || !self.folders.contains_key(path) {
            return false;
        }
        if path == self.root {
            return true;
        }
        if scope::relative(&self.root, path).is_none() {
            return false;
        }
        loop {
            let parent = paths::parent(path);
            let root = scope::same_folder(&self.root, parent);
            let key = if root { &self.root } else { parent };
            if !self.open.contains(path)
                || !self.folders.get(key).is_some_and(|entries| {
                    entries.iter().any(|entry| {
                        entry.path == path && entry.is_directory && !entry.is_symbolic_link
                    })
                })
            {
                return false;
            }
            if root {
                return true;
            }
            if parent.len() >= path.len() {
                return false;
            }
            path = parent;
        }
    }

    pub(in crate::tree) fn visible_folders(&self, visible: Range<usize>) -> Vec<&str> {
        if !self.loaded_folder(&self.root) {
            return Vec::new();
        }
        let mut candidates = vec![self.root.as_str()];
        if self.open.is_empty() {
            return candidates;
        }
        let end = visible.end.min(self.rows.len());
        for row in &self.rows[visible.start.min(end)..end] {
            let entry = &row.entry;
            let parent = paths::parent(&entry.path);
            for path in [parent, entry.path.as_str()] {
                if self.open.contains(path)
                    && !candidates.contains(&path)
                    && self.loaded_folder(path)
                {
                    candidates.push(path);
                }
            }
        }
        candidates
    }

    pub(in crate::tree) fn update_visible(
        &mut self,
        folder: &str,
        mut listing: Listing,
    ) -> Option<Subtrees> {
        if listing.truncated
            || listing.skipped_directories != 0
            || !listing
                .path
                .as_deref()
                .is_some_and(|path| scope::same_folder(folder, path))
            || !self.loaded_folder(folder)
        {
            return None;
        }
        listing.entries.retain(|entry| {
            entry.name != ".git"
                && !(paths::windows(folder) && entry.name.eq_ignore_ascii_case(".git"))
        });
        let current = self.folders.get(folder)?;
        if current
            .iter()
            .map(|entry| entry.as_ref())
            .eq(listing.entries.iter())
        {
            return None;
        }
        let mut seen = HashSet::new();
        if listing
            .entries
            .iter()
            .any(|entry| !entry.belongs_to(folder, false) || !seen.insert(&entry.path))
        {
            return None;
        }
        Some(self.list(folder.to_owned(), listing))
    }
}
