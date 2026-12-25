use crate::paths;
use anyhow::{Result, ensure};
use icu_normalizer::DecomposingNormalizer;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(super) const CHANGED: &str =
    "The source files changed. Check Git access again to review the current files.";
const MAX_FILES: usize = 200;
const MAX_FILE: usize = 1024 * 1024;
const MAX_TOTAL: usize = 8 * MAX_FILE;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(in crate::git) struct Snapshot {
    project_id: String,
    folder_path: String,
    pub needs_initial_commit: Option<bool>,
    pub home_relative_path: Option<String>,
    pub env_files: Vec<Entry>,
}

#[derive(Deserialize, PartialEq, Eq)]
pub(in crate::git) struct Entry {
    pub path: String,
    pub size: usize,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Content {
    path: String,
    contents: String,
}

impl Snapshot {
    pub(super) fn matches(&self, id: &str, folder: &str) -> bool {
        !id.is_empty()
            && self.project_id.eq_ignore_ascii_case(id)
            && !folder.is_empty()
            && self.folder_path == folder
    }

    pub(super) fn checked(mut self, id: &str, folder: &str) -> Result<Self> {
        ensure!(self.matches(id, folder), "{CHANGED}");
        if let Some(home) = &self.home_relative_path {
            let directory = if paths::windows(folder) {
                folder.replace('\\', "/")
            } else {
                folder.to_string()
            };
            ensure!(
                relative(home)
                    && directory
                        .strip_suffix(home)
                        .is_some_and(|prefix| prefix.ends_with('/')),
                "{CHANGED}"
            );
            if home.split('/').any(|part| part.starts_with('.')) {
                self.home_relative_path = None;
            }
        }
        ensure!(self.env_files.len() <= MAX_FILES, "{CHANGED}");
        let mut names = HashSet::new();
        for entry in &self.env_files {
            ensure!(
                relative(&entry.path)
                    && env_name(paths::leaf(&entry.path))
                    && names.insert(file_key(&entry.path))
                    && entry.size <= MAX_FILE,
                "{CHANGED}"
            );
        }
        self.env_files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        Ok(self)
    }

    pub fn fits(&self) -> bool {
        self.env_files.iter().map(|file| file.size).sum::<usize>() <= MAX_TOTAL
    }

    pub(super) fn check_contents(&self, files: &mut [Content]) -> Result<()> {
        ensure!(
            self.fits() && files.len() == self.env_files.len(),
            "{CHANGED}"
        );
        files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        for (file, entry) in files.iter().zip(&self.env_files) {
            ensure!(
                file.path == entry.path
                    && file.contents.len() == entry.size
                    && !file.contents.contains(['\0', '\u{fffd}']),
                "{CHANGED}"
            );
        }
        Ok(())
    }
}

fn file_key(path: &str) -> String {
    DecomposingNormalizer::new_nfd()
        .normalize_iter(path.chars())
        .flat_map(char::to_lowercase)
        .collect()
}

fn relative(path: &str) -> bool {
    path.len() <= 4096
        && path.split('/').all(|component| {
            !component.is_empty()
                && component.len() <= 255
                && component.trim() == component
                && !component.eq_ignore_ascii_case(".git")
                && paths::valid_windows_name(component)
                && !component.contains([
                    '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}',
                    '\u{2067}', '\u{2068}', '\u{2069}',
                ])
        })
}

fn env_name(name: &str) -> bool {
    matches!(name, ".env" | ".envrc" | ".dev.vars")
        || [".env.", ".dev.vars."].iter().any(|suffix| {
            name.strip_prefix(suffix)
                .is_some_and(|value| !value.is_empty())
        })
}
