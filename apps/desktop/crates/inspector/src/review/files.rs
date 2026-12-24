use crate::git::{Change, Comparison, Refs, Snapshot};
use gpui::SharedString;
use gpui_component::diff::DiffFile;
use std::collections::{HashMap, HashSet};

#[derive(Clone)]
pub struct File {
    pub diff: DiffFile,
    pub notice: Option<&'static str>,
    fingerprint: Option<String>,
    old_path: Option<String>,
}
impl File {
    pub fn can_mark(&self) -> bool {
        self.fingerprint.is_some()
    }
}

#[derive(Default)]
pub struct Prepared {
    pub files: Vec<File>,
    by_path: HashMap<SharedString, usize>,
}

impl Prepared {
    pub fn build(changes: &[Change], previous: &Self) -> anyhow::Result<Self> {
        let mut files = Vec::with_capacity(changes.len());
        for change in changes {
            if let Some(file) = previous.find(&change.path)
                && file.fingerprint.is_some()
                && file.fingerprint == change.fingerprint
                && file.old_path == change.old_path
                && file.notice.is_none()
            {
                files.push(file.clone());
                continue;
            }
            let (diff, notice) = match change.compare()? {
                Comparison::Text(diff) => (diff, None),
                Comparison::Notice(message) => (change.header_only()?, Some(message)),
            };
            files.push(File {
                diff,
                notice,
                fingerprint: change.fingerprint.clone(),
                old_path: change.old_path.clone(),
            });
        }
        let by_path = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.diff.path().clone(), index))
            .collect();
        Ok(Self { files, by_path })
    }
    pub fn find(&self, path: &str) -> Option<&File> {
        self.files.get(*self.by_path.get(path)?)
    }
}

#[derive(Clone, Default, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Viewed(pub(super) HashMap<String, String>);
impl Viewed {
    pub fn has(&self, file: &File) -> bool {
        file.fingerprint.is_some()
            && self.0.get(file.diff.path().as_str()) == file.fingerprint.as_ref()
    }
    pub fn toggle(&mut self, file: &File, data: &Snapshot) -> bool {
        let Some(value) = &file.fingerprint else {
            return false;
        };
        let current: HashSet<_> = data
            .files
            .iter()
            .map(|change| change.path.as_str())
            .collect();
        self.0.retain(|path, _| current.contains(path.as_str()));
        if self.has(file) {
            self.0.remove(file.diff.path().as_str());
            false
        } else {
            self.0.insert(file.diff.path().to_string(), value.clone());
            true
        }
    }
    pub fn reconcile(
        &self,
        previous: &Viewed,
        old: &Prepared,
        new: &Prepared,
    ) -> (Vec<SharedString>, Vec<SharedString>) {
        let mut collapse = Vec::new();
        let mut expand = Vec::new();
        for file in &new.files {
            let path = file.diff.path();
            let was = old.find(path).is_some_and(|f| previous.has(f));
            if self.has(file) != was {
                if was {
                    expand.push(path.clone());
                } else {
                    collapse.push(path.clone());
                }
            }
        }
        (collapse, expand)
    }
}

impl Refs {
    pub fn matches(&self, query: &str) -> Vec<&str> {
        const LIMIT: usize = 8;
        let needle = query.trim().to_lowercase();
        let mut result = Vec::new();
        for branch in &self.branches {
            if branch.name.eq_ignore_ascii_case(&needle) {
                result.insert(0, branch.name.as_str());
                result.truncate(LIMIT);
                break;
            }
            if result.len() < LIMIT && branch.name.to_lowercase().contains(&needle) {
                result.push(branch.name.as_str());
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn exact_branch_match_survives_result_limit() {
        let mut refs = Refs::default();
        for i in 0..15 {
            refs.branches.push(crate::git::Branch {
                name: format!("feature-{i}"),
            });
        }
        refs.branches.push(crate::git::Branch {
            name: "feature".into(),
        });
        refs.current_branch = Some("feature".into());
        let matches = refs.matches("feature");
        assert_eq!(matches[0], "feature");
        assert_eq!(matches.len(), 8);
        assert_eq!(refs.matches("").len(), 8);
    }

    #[test]
    fn viewed_state_tracks_fingerprint_including_binary_files() {
        let mut data: Snapshot = serde_json::from_value(
            json!({"repositoryRoot":"/","revision":"v","truncated":false,
 "files":[{"path":"a","fingerprint":"v","status":"modified","oldText":"one","newText":"two"},
 {"path":"pic","status":"added","fingerprint":"image","omitted":"binary"}]}),
        )
        .unwrap();
        let old = Prepared::build(&data.files, &Prepared::default()).unwrap();
        assert_eq!(old.find("pic").unwrap().notice, Some("Binary file"));
        let mut viewed = Viewed::default();
        assert!(viewed.toggle(old.find("a").unwrap(), &data));
        data.files[0].fingerprint = Some("next".into());
        let new = Prepared::build(&data.files, &old).unwrap();
        let (_, expand) = viewed.reconcile(&viewed, &old, &new);
        assert_eq!(expand[0].as_str(), "a");
        assert!(!viewed.has(new.find("a").unwrap()));
    }
}
