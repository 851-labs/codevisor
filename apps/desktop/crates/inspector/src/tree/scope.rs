use crate::paths;
use std::{borrow::Cow, collections::HashSet};

pub(super) fn same_folder(root: &str, path: &str) -> bool {
    if root.is_empty() || path.is_empty() {
        return false;
    }
    if paths::windows(root) {
        return paths::same_windows_path(
            root.trim_end_matches(['/', '\\']),
            path.trim_end_matches(['/', '\\']),
        );
    }
    root.trim_end_matches('/') == path.trim_end_matches('/')
}

pub(super) fn relative<'a>(root: &str, path: &'a str) -> Option<&'a str> {
    let windows = paths::windows(root);
    let separator = |c| c == '/' || windows && c == '\\';
    if !windows && !root.starts_with('/') {
        return None;
    }
    let root = root.trim_end_matches(separator);
    let (prefix, tail) = path.split_at_checked(root.len())?;
    if prefix != root && !(windows && paths::same_windows_path(prefix, root)) {
        return None;
    }
    let relative = tail.strip_prefix(separator)?;
    let valid = relative.split(separator).all(|part| {
        !matches!(part, "" | "." | ".." | ".git")
            && !part.contains('\0')
            && !(windows && part.eq_ignore_ascii_case(".git"))
    });
    valid.then_some(relative)
}

#[derive(Default)]
pub(super) struct Subtrees(HashSet<String>);

impl Subtrees {
    pub fn new<'a>(roots: impl IntoIterator<Item = &'a str>) -> Self {
        Self(
            roots
                .into_iter()
                .map(|path| key(path).into_owned())
                .collect(),
        )
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn contains(&self, path: &str) -> bool {
        let normalized = key(path);
        let mut current: &str = normalized.as_ref();
        loop {
            if self.0.contains(current) {
                return true;
            }
            let Some((parent, _)) = current.rsplit_once('/') else {
                return false;
            };
            current = parent;
        }
    }
}

fn key(path: &str) -> Cow<'_, str> {
    if paths::windows(path) {
        Cow::Owned(path.replace('\\', "/").to_ascii_lowercase())
    } else {
        Cow::Borrowed(path)
    }
}
