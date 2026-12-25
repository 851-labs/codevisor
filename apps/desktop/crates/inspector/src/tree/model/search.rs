use super::super::directory::{Directory, FOLDER_CHANGED, entries};
use super::{Entry, Listing, Model, Row, Subtrees, paths, scope};
use desktop_core::segment;
use std::sync::Arc;

pub(super) struct Folder {
    path: String,
    prefix: String,
    listing: bool,
    state: State,
}

#[derive(PartialEq)]
enum State {
    Loading,
    Ready,
    Retired,
}

impl Model {
    pub(in crate::tree) fn directory(&self) -> Directory {
        match &self.search_folder {
            Some(folder) => Directory::Selected {
                root: self.root.clone(),
                folder: folder.path.clone(),
            },
            None => Directory::Workspace,
        }
    }

    pub fn search_root(&self) -> Option<&str> {
        match &self.search_folder {
            Some(folder) => (folder.state == State::Ready).then_some(&folder.path),
            None => Some(&self.root),
        }
    }

    pub fn listing_folder(&self) -> bool {
        self.search_folder
            .as_ref()
            .is_some_and(|folder| folder.listing && folder.state == State::Ready)
    }

    pub fn folder_query(&mut self, path: &str) -> Option<String> {
        let entry = &self.rows.get(self.index(path)?)?.entry;
        if !entry.is_directory || entry.is_symbolic_link {
            return None;
        }
        let prefix = format!("{}/", paths::relative(&self.root, path));
        self.search_folder = Some(Folder {
            path: path.into(),
            prefix: prefix.clone(),
            listing: false,
            state: State::Loading,
        });
        Some(prefix)
    }

    pub(super) fn retire_search(&mut self, removed: &Subtrees) {
        if self
            .search_folder
            .as_ref()
            .is_some_and(|folder| removed.contains(&folder.path))
        {
            self.reject_directory();
        }
    }

    pub fn reject_directory(&mut self) {
        if let Some(folder) = &mut self.search_folder {
            folder.state = State::Retired;
            self.search_notice = Some(FOLDER_CHANGED);
            self.search(Some(Vec::new()));
        }
    }

    pub fn begin_search(&mut self, value: &str) -> Option<String> {
        self.search_notice = None;
        self.search_folder
            .take_if(|folder| !value.starts_with(&folder.prefix));
        let query = value.trim();
        if query.is_empty() || self.root.is_empty() {
            self.search(None);
            return None;
        }
        self.search(Some(Vec::new()));
        let (directory, query) = match &mut self.search_folder {
            Some(folder) if folder.state == State::Retired => {
                self.search_notice = Some(FOLDER_CHANGED);
                return None;
            }
            Some(folder) => {
                folder.state = State::Loading;
                let suffix = value[folder.prefix.len()..].trim();
                folder.listing = suffix.is_empty();
                if folder.listing {
                    return Some(entries(&folder.path));
                }
                (&folder.path, suffix)
            }
            None => (&self.root, query),
        };
        let query = if paths::windows(directory) {
            segment(&query.replace('/', "\\"))
        } else {
            segment(query)
        };
        Some(format!("{}&query={query}", paths::fs("search", directory)))
    }

    pub fn finish_search(&mut self, mut listing: Listing) {
        if let Some(folder) = &mut self.search_folder {
            if folder.state == State::Retired
                || listing
                    .path
                    .as_deref()
                    .is_none_or(|path| !scope::same_folder(&folder.path, path))
            {
                self.reject_directory();
                return;
            }
            folder.state = State::Ready;
            listing
                .entries
                .retain(|entry| entry.belongs_to(&folder.path, !folder.listing));
        }
        self.search_notice = if listing.truncated {
            Some("Search limit reached. Try a more specific filename or search inside a folder.")
        } else if listing.skipped_directories > 0 {
            Some("Some folders couldn’t be searched.")
        } else {
            None
        };
        self.search(Some(listing.entries));
    }

    pub fn search(&mut self, results: Option<Vec<Entry>>) {
        self.searching = results.is_some();
        self.reset_selection();
        if let Some(results) = results {
            self.rows = results
                .into_iter()
                .filter(|entry| entry.belongs_to(&self.root, true))
                .map(|e| Row {
                    entry: Arc::new(e),
                    depth: 0,
                })
                .collect();
            self.select_pending();
        } else {
            self.rebuild();
        }
    }
}
