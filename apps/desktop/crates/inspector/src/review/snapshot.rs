use super::files::Prepared;
use crate::{
    git::{Change, Snapshot},
    paths,
};
use anyhow::{Result, ensure};
use std::{collections::HashSet, sync::Arc};

pub(super) struct Page {
    pub data: Arc<Snapshot>,
    pub prepared: Arc<Prepared>,
    pub target: Option<String>,
}

impl Page {
    pub fn prepare(
        data: Arc<Snapshot>,
        target: Option<String>,
        previous: &Prepared,
    ) -> Result<Self> {
        validate(&data)?;
        let selected = target.as_deref().and_then(|path| resolve(&data, path));
        let changes = match (target.as_ref(), selected) {
            (None, _) => data.files.as_slice(),
            (_, Some(file)) => std::slice::from_ref(file),
            _ => &[],
        };
        let prepared = Arc::new(Prepared::build(changes, previous)?);
        let target = selected.map(|file| absolute(&data, file)).or(target);
        Ok(Self {
            data,
            prepared,
            target,
        })
    }

    pub fn same_files(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.data, &other.data)
            || (self.data.repository_root == other.data.repository_root
                && self.data.files.len() == other.data.files.len()
                && self.data.files.iter().zip(&other.data.files).all(|(a, b)| {
                    a.path == b.path && a.old_path == b.old_path && a.status == b.status
                }))
    }

    pub fn selected(&self) -> Option<&Change> {
        let path = self.target.as_deref()?;
        resolve(&self.data, path)
    }

    pub fn open_path(&self) -> Option<&str> {
        let file = self.selected()?;
        if file.status == "deleted" {
            return None;
        }
        self.target.as_deref()
    }

    pub fn contains(&self, path: &str) -> bool {
        resolve(&self.data, path).is_some_and(|file| absolute(&self.data, file) == path)
    }
}

pub(super) fn absolute(data: &Snapshot, file: &Change) -> String {
    paths::absolute(&data.repository_root, &file.path)
}

fn resolve<'a>(data: &'a Snapshot, path: &str) -> Option<&'a Change> {
    let root = &data.repository_root;
    if path.is_empty() || path == root {
        return None;
    }
    if let Some(index) = data.index(root, path) {
        return data.files.get(index);
    }
    if !paths::windows(root) {
        return None;
    }
    let relative = paths::relative(root, path);
    data.files
        .iter()
        .find(|file| paths::same_windows_path(&relative, &file.path))
        .or_else(|| {
            data.files.iter().find(|file| {
                file.old_path
                    .as_ref()
                    .is_some_and(|old| paths::same_windows_path(&relative, old))
            })
        })
}

fn validate(data: &Snapshot) -> Result<()> {
    let root = &data.repository_root;
    let windows = paths::windows(root);
    let separator = |c| c == '/' || windows && c == '\\';
    ensure!(
        (root.starts_with('/') || windows)
            && !root.contains('\0')
            && !root.split(separator).any(|part| matches!(part, "." | "..")),
        "Invalid Git repository root"
    );
    let mut seen = HashSet::new();
    for file in &data.files {
        ensure!(seen.insert(&file.path), "Duplicate path in Git changes");
        for path in std::iter::once(&file.path).chain(&file.old_path) {
            ensure!(
                paths::valid_git_path(path, windows),
                "Invalid path in Git changes"
            );
        }
    }
    Ok(())
}
