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
    pub(super) fn line_totals(&self) -> Option<(usize, usize)> {
        self.files
            .iter()
            .map(|file| (file.diff.additions(), file.diff.deletions()))
            .reduce(|(a, d), (add, del)| (a + add, d + del))
    }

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

#[derive(Default)]
pub(super) struct Folds {
    root: String,
    overrides: HashMap<SharedString, bool>,
}

impl Folds {
    pub fn capture(
        page: &super::snapshot::Page,
        viewed: &Viewed,
        collapsed: impl Fn(&str) -> bool,
    ) -> Self {
        let overrides = page
            .prepared
            .files
            .iter()
            .filter_map(|file| {
                let path = file.diff.path();
                let fold = collapsed(path);
                (fold != viewed.has(file)).then(|| (path.clone(), fold))
            })
            .collect();
        Self {
            root: page.data.repository_root.clone(),
            overrides,
        }
    }

    pub fn restore(&self, page: &super::snapshot::Page, viewed: &Viewed) -> Vec<SharedString> {
        let overrides = (self.root == page.data.repository_root).then_some(&self.overrides);
        page.prepared
            .files
            .iter()
            .filter(|file| {
                overrides
                    .and_then(|folds| folds.get(file.diff.path()))
                    .copied()
                    .unwrap_or_else(|| viewed.has(file))
            })
            .map(|file| file.diff.path().clone())
            .collect()
    }
}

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
    fn totals_count_only_lines_in_the_active_file_filter_including_viewed_files() {
        let data: Snapshot = serde_json::from_value(json!({
            "repositoryRoot":"/repo","revision":"one","truncated":true,
            "files":[
                {"path":"modified","status":"modified","fingerprint":"a..b","oldText":"x\ny\n","newText":"x\nz\nextra\n"},
                {"path":"renamed","status":"renamed","oldPath":"old","oldText":"moved","newText":"moved"},
                {"path":"deleted","status":"deleted","oldText":"one\ntwo\n"},
                {"path":"binary","status":"added","omitted":"binary"},
                {"path":"large","status":"modified","omitted":"tooLarge"}
            ]
        })).unwrap();
        let all = Prepared::build(&data.files, None).unwrap();
        assert_eq!(all.line_totals(), Some((2, 3)));
        assert!(Viewed::default().toggle(all.find("modified").unwrap(), &data));
        assert_eq!(all.line_totals(), Some((2, 3)));
        let selected = Prepared::build(&data.files[..1], Some((&all, &data.files))).unwrap();
        assert_eq!(selected.line_totals(), Some((2, 1)));
        let notices = Prepared::build(&data.files[3..], None).unwrap();
        assert_eq!(notices.line_totals(), Some((0, 0)));
        assert_eq!(Prepared::default().line_totals(), None);
    }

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
