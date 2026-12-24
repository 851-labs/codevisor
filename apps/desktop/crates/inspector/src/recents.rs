use crate::{FilePane, paths};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const LIMIT: usize = 20;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct FileRecents(BTreeMap<String, Vec<String>>);

fn scope(root: &str) -> String {
    if paths::windows(root) {
        root.replace('\\', "/")
            .trim_end_matches('/')
            .to_ascii_lowercase()
            + "/"
    } else if root.is_empty() {
        String::new()
    } else {
        root.trim_end_matches('/').to_owned() + "/"
    }
}

fn includes(root: &str, path: &str) -> bool {
    if root.is_empty() || path.ends_with(['/', '\\']) {
        return false;
    }
    let Some((prefix, relative)) = path.split_at_checked(root.len()) else {
        return false;
    };
    let windows = paths::windows(root) || root.starts_with("//");
    if prefix != root && !(windows && paths::same_windows_path(prefix, root)) {
        return false;
    }
    relative
        .split(|c| c == '/' || windows && c == '\\')
        .all(|part| !matches!(part, "" | "." | ".."))
}

impl FileRecents {
    pub fn record(&mut self, root: &str, path: &str) -> bool {
        let root = scope(root);
        if !includes(&root, path) {
            return false;
        }
        let files = self.0.entry(root).or_default();
        if files.first().is_some_and(|saved| saved == path) {
            return false;
        }
        files.retain(|saved| !FilePane::same_path(saved, path));
        files.insert(0, path.into());
        files.truncate(LIMIT);
        true
    }

    pub(crate) fn paths(&self, root: &str) -> &[String] {
        self.0
            .get(&scope(root))
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    pub fn rename(&mut self, from: &str, to: &str) -> bool {
        let mut changed = false;
        for (root, files) in &mut self.0 {
            let mut seen = Vec::new();
            for path in files.iter() {
                let path = if let Some(new) = paths::renamed(path, from, to) {
                    changed = true;
                    if !includes(root, &new) {
                        continue;
                    }
                    new
                } else {
                    path.clone()
                };
                if !seen
                    .iter()
                    .any(|prior: &String| FilePane::same_path(prior, &path))
                {
                    seen.push(path);
                }
            }
            *files = seen;
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_paths_restore_in_most_recent_order_per_root_and_machine_profile() {
        let mut recent = FileRecents::default();
        for n in 0..23 {
            assert!(recent.record("/repo", &format!("/repo/file{n}")));
        }
        recent.record("/repo/", "/repo/file5");
        assert!(!recent.record("/repo", "/repo/file5"));
        recent.record("/repo/other", "/repo/other/lib.rs");
        let restored: FileRecents =
            serde_json::from_value(serde_json::to_value(recent).unwrap()).unwrap();
        assert_eq!(restored.paths("/repo").len(), 20);
        assert_eq!(
            restored.paths("/repo")[..2],
            ["/repo/file5", "/repo/file22"]
        );
        assert_eq!(restored.paths("/repo/").last().unwrap(), "/repo/file3");
        assert_eq!(restored.paths("/repo/other"), ["/repo/other/lib.rs"]);
        assert!(FileRecents::default().paths("/repo").is_empty());
    }

    #[test]
    fn folders_other_roots_attachments_and_escapes_stay_out() {
        let mut recent = FileRecents::default();
        for path in [
            "/repo",
            "/repo/",
            "/repo/sub/",
            "/repo/../private",
            "/repo-other/f",
            "https://attachments.codevisor.invalid/id?name=index.md",
            "plain",
            "/repo//tmp/x",
        ] {
            assert!(!recent.record("/repo", path), "{path}");
        }
        assert!(!recent.record("", "/top"));
        assert!(recent.record("/", "/top"));
        assert!(recent.record("/repo", "/repo/a#L1"));
    }

    #[test]
    fn windows_paths_match_across_separators_and_rename_as_a_group() {
        let mut recent = FileRecents::default();
        recent.record(r"C:\Repo", r"c:\repo\docs\one");
        recent.record("C:/repo/", "C:/Repo/docs/two");
        recent.record("c:/repo", "C:/Repo/docs/one");
        assert!(!recent.record("C:/repo", r"C:\Repo\..\outside"));
        assert!(recent.rename(r"c:\Repo\Docs", r"C:\Repo\guides"));
        assert_eq!(
            recent.paths("c:/REPO"),
            [r"C:\Repo\guides\one", r"C:\Repo\guides\two"]
        );
        assert!(recent.rename("C:/repo/guides/one", "C:/repo/guides/two"));
        assert_eq!(recent.paths(r"C:\Repo").len(), 1);
        assert!(recent.rename("C:/Repo/guides", "D:/elsewhere"));
        assert!(recent.paths("C:/repo").is_empty());
        assert!(recent.record(r"\\server\repo", r"\\SERVER\repo\dir\file"));
        assert_eq!(recent.paths(r"\\server\repo").len(), 1);
    }
}
