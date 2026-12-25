use crate::git::{Change, Comparison, Snapshot};
use gpui::SharedString;
use gpui_component::diff::{DiffFile, DiffLinePosition, DiffSide};
use similar::DiffOp;
use std::collections::{HashMap, HashSet};

#[derive(Clone)]
pub struct File {
    pub diff: DiffFile,
    pub notice: Option<&'static str>,
    edits: std::sync::Arc<[DiffOp]>,
    fingerprint: Option<String>,
}
impl File {
    pub(super) fn edit_at(&self, position: &DiffLinePosition) -> Option<(DiffOp, bool)> {
        let index = self.edits.partition_point(|op| {
            let end = match position.side() {
                DiffSide::Original => op.old_range().end,
                DiffSide::Modified => op.new_range().end,
            };
            end < position.line()
        });
        self.edits
            .get(index)
            .map(|edit| (*edit, index + 1 == self.edits.len()))
    }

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
    pub fn build(changes: &[Change], previous: Option<(&Self, &[Change])>) -> anyhow::Result<Self> {
        let mut files = Vec::with_capacity(changes.len());
        for change in changes {
            if let Some((prior, sources)) = previous
                && let Some(index) = prior.index(&change.path)
                && sources.get(index) == Some(change)
            {
                files.push(prior.files[index].clone());
                continue;
            }
            let (diff, notice, edits) = match change.compare()? {
                Comparison::Text(diff, edits) => (diff, None, edits),
                Comparison::Notice(message) => {
                    (change.header_only()?, Some(message), Default::default())
                }
            };
            files.push(File {
                diff,
                notice,
                edits,
                fingerprint: change.fingerprint.clone(),
            });
        }
        let by_path = files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.diff.path().clone(), index))
            .collect();
        Ok(Self { files, by_path })
    }
    pub fn index(&self, path: &str) -> Option<usize> {
        self.by_path.get(path).copied()
    }
    pub fn find(&self, path: &str) -> Option<&File> {
        self.files.get(self.index(path)?)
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn viewed_state_tracks_fingerprint_including_binary_files() {
        let mut data: Snapshot = serde_json::from_value(
            json!({"repositoryRoot":"/","revision":"v","truncated":false,
 "files":[{"path":"a","fingerprint":"v","status":"modified","oldText":"one","newText":"two"},
 {"path":"pic","status":"added","fingerprint":"image","omitted":"binary"}]}),
        )
        .unwrap();
        let old = Prepared::build(&data.files, None).unwrap();
        assert_eq!(old.find("pic").unwrap().notice, Some("Binary file"));
        let mut viewed = Viewed::default();
        assert!(viewed.toggle(old.find("a").unwrap(), &data));
        data.files[0].fingerprint = Some("next".into());
        let new = Prepared::build(&data.files, None).unwrap();
        let (_, expand) = viewed.reconcile(&viewed, &old, &new);
        assert_eq!(expand[0].as_str(), "a");
        assert!(!viewed.has(new.find("a").unwrap()));
    }
}
