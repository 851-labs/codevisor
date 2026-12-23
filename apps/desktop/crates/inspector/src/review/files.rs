use crate::git::{Comparison, Refs, Snapshot};
use gpui::SharedString;
use gpui_component::diff::DiffFile;
use std::collections::HashMap;

#[derive(Clone)]
pub struct File {
    pub diff: DiffFile,
    pub notice: Option<&'static str>,
    fingerprint: Option<String>,
}
#[derive(Default)]
pub struct Prepared {
    pub files: Vec<File>,
}

impl Prepared {
    pub fn build(data: &Snapshot, index: Option<usize>, previous: &Self) -> anyhow::Result<Self> {
        let mut files = Vec::new();
        for (ix, change) in data.files.iter().enumerate() {
            if index.is_some_and(|n| n != ix) {
                continue;
            }
            if let Some(file) = previous.find(&change.path)
                && file.fingerprint.is_some()
                && file.fingerprint == change.fingerprint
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
            });
        }
        Ok(Self { files })
    }
    pub fn find(&self, path: &str) -> Option<&File> {
        self.files.iter().find(|f| f.diff.path().as_str() == path)
    }
}

#[derive(Default)]
pub struct Viewed(HashMap<SharedString, String>);
impl Viewed {
    pub fn has(&self, file: &File) -> bool {
        file.fingerprint.is_some() && self.0.get(file.diff.path()) == file.fingerprint.as_ref()
    }
    pub fn toggle(&mut self, file: &File) -> bool {
        let Some(value) = &file.fingerprint else {
            return false;
        };
        if self.has(file) {
            self.0.remove(file.diff.path());
            false
        } else {
            self.0.insert(file.diff.path().clone(), value.clone());
            true
        }
    }
    pub fn reconcile(
        &self,
        old: &Prepared,
        new: &Prepared,
    ) -> (Vec<SharedString>, Vec<SharedString>) {
        let mut collapse = Vec::new();
        let mut expand = Vec::new();
        for file in &new.files {
            let path = file.diff.path();
            let was = old.find(path).is_some_and(|f| self.has(f));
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
        let needle = query.trim().to_lowercase();
        let mut result = Vec::new();
        for branch in &self.branches {
            if Some(&branch.name) == self.current_branch.as_ref() {
                continue;
            }
            if branch.name.eq_ignore_ascii_case(&needle) {
                result.insert(0, branch.name.as_str());
                break;
            }
            if result.len() < 8 && branch.name.to_lowercase().contains(&needle) {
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
        assert_eq!(refs.matches("feature")[0], "feature");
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
        let old = Prepared::build(&data, None, &Prepared::default()).unwrap();
        assert_eq!(old.find("pic").unwrap().notice, Some("Binary file"));
        let mut viewed = Viewed::default();
        assert!(viewed.toggle(old.find("a").unwrap()));
        data.files[0].fingerprint = Some("next".into());
        let new = Prepared::build(&data, None, &old).unwrap();
        let (_, expand) = viewed.reconcile(&old, &new);
        assert_eq!(expand[0].as_str(), "a");
        assert!(!viewed.has(new.find("a").unwrap()));
    }
}
