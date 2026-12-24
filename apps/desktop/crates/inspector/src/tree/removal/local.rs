#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use super::{Entry, Removed};
use crate::tree::scope;
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Component, Path},
    sync::Arc,
};

#[cfg(target_os = "linux")]
use linux::recycle_item;
#[cfg(target_os = "macos")]
use macos::recycle_item;
#[cfg(windows)]
use windows::recycle_item;

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn recycle_item(_: &Entry) -> Result<()> {
    anyhow::bail!("Recycling is unavailable on this system.")
}

const INVALID: &str = "Choose an item inside this workspace.";
const CHANGED: &str = "The file or folder changed. Refresh the tree and try again.";

pub(super) fn recycle(root: &str, entries: Vec<Arc<Entry>>) -> Result<Removed> {
    ensure!(!entries.is_empty(), INVALID);
    let relative = entries
        .iter()
        .map(|entry| relative_path(root, entry))
        .collect::<Result<Vec<_>>>()?;
    #[cfg(windows)]
    windows::check_volume(Path::new(root))?;
    let workspace = fs::canonicalize(root).context("Couldn’t locate the workspace folder.")?;
    #[cfg(windows)]
    windows::check_volume(&workspace)?;
    if entries.len() > 1 {
        for (entry, path) in entries.iter().zip(&relative) {
            check_entry(&workspace, entry, path)?;
        }
    }
    let result = entries
        .iter()
        .zip(relative)
        .enumerate()
        .try_for_each(|(index, (entry, path))| {
            check_entry(&workspace, entry, path)
                .and_then(|_| recycle_item(entry))
                .map_err(|error| (index, error))
        });
    match result {
        Ok(()) => Ok(Removed::all(entries)),
        Err((index, error)) => Removed::stopped(entries, index, error),
    }
}

fn relative_path<'a>(root: &str, entry: &'a Entry) -> Result<&'a Path> {
    let path = Path::new(&entry.path);
    ensure!(Path::new(root).is_absolute() && path.is_absolute(), INVALID);
    ensure!(
        !root.contains('\0')
            && !root.starts_with("//")
            && !path.components().any(|part| part == Component::ParentDir),
        INVALID
    );
    let relative = scope::relative(root, &entry.path).context(INVALID)?;
    ensure!(
        path.file_name()
            .is_some_and(|name| name == entry.name.as_str()),
        INVALID
    );
    #[cfg(windows)]
    ensure!(windows::valid_path(&entry.path), INVALID);
    Ok(Path::new(relative))
}

fn check_entry(workspace: &Path, entry: &Entry, relative: &Path) -> Result<()> {
    let path = Path::new(&entry.path);
    let parent = fs::canonicalize(path.parent().context(INVALID)?).context(CHANGED)?;
    ensure!(
        parent == workspace.join(relative.parent().context(INVALID)?),
        CHANGED
    );
    let kind = fs::symlink_metadata(path).context(CHANGED)?.file_type();
    let same_kind = if entry.is_symbolic_link {
        kind.is_symlink()
    } else if entry.is_directory {
        kind.is_dir()
    } else {
        kind.is_file()
    };
    ensure!(same_kind, CHANGED);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, name: &str) -> Entry {
        Entry {
            path: path.into(),
            name: name.into(),
            is_directory: false,
            is_symbolic_link: false,
        }
    }

    #[test]
    fn a_recycle_candidate_must_be_an_unambiguous_workspace_child() {
        let root = if cfg!(windows) { "C:/repo" } else { "/repo" };
        let item = entry(&format!("{root}/sub/文 $file; -"), "文 $file; -");
        assert_eq!(
            relative_path(root, &item).unwrap(),
            Path::new("sub/文 $file; -")
        );
        for path in [
            "other/item",
            "/item",
            "/../item",
            "/sub/../../item",
            "/./item",
            "//item",
            "/.git/item",
            "/sub/.git/item",
            "/sub/\0/item",
            "/sub/item/",
        ] {
            let item = entry(&format!("{root}{path}"), "item");
            assert_eq!(
                relative_path(root, &item).is_ok(),
                path == "/item",
                "{path}"
            );
        }
        assert!(relative_path(root, &entry(root, "repo")).is_err());
        assert!(relative_path(root, &entry("item", "item")).is_err());
        assert!(relative_path(root, &entry(&format!("{root}/other"), "item")).is_err());
        let escaped = format!("{root}/../other");
        assert!(relative_path(&escaped, &entry(&format!("{escaped}/item"), "item")).is_err());
    }
}
