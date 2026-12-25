use crate::paths;
use anyhow::Result;
use desktop_core::segment;
use gpui_component::diff::{DiffFile, DiffSide};
use serde::{Deserialize, Serialize};
use similar::{DiffOp, TextDiff};
use std::time::Duration;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Uncommitted,
    Unstaged,
    Staged,
    LastTurn,
    #[default]
    #[serde(other)]
    Branch,
}

impl Scope {
    pub const ALL: [Self; 5] = [
        Self::Branch,
        Self::Uncommitted,
        Self::Staged,
        Self::Unstaged,
        Self::LastTurn,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Self::Uncommitted => "Uncommitted",
            Self::Unstaged => "Unstaged",
            Self::Staged => "Staged",
            Self::Branch => "Branch",
            Self::LastTurn => "Last Turn",
        }
    }

    pub fn empty(self) -> &'static str {
        match self {
            Self::Branch => "No Changes on This Branch",
            Self::Uncommitted => "No Uncommitted Changes",
            Self::Staged => "No Staged Changes",
            Self::Unstaged => "No Unstaged Changes",
            Self::LastTurn => "No Changes Since the Last Turn",
        }
    }

    pub fn query(self, cwd: &str, base: Option<&str>, revision: Option<&str>) -> String {
        let mode = match self {
            Self::Uncommitted => "uncommitted",
            Self::Unstaged => "unstaged",
            Self::Staged => "staged",
            Self::Branch => "branch",
            Self::LastTurn => "lastTurn",
        };
        let mut url = format!("{}&mode={mode}", paths::fs("git/diff", cwd));
        if self == Self::Branch
            && let Some(base) = base
        {
            url.push_str(&format!("&base={}", segment(base)));
        }
        if let Some(revision) = revision {
            url.push_str(&format!("&revision={}", segment(revision)));
        }
        url
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Refs {
    pub current_branch: Option<String>,
    pub default_base: Option<String>,
    pub branches: Vec<Branch>,
}

#[derive(Deserialize)]
pub struct Branch {
    pub name: String,
    #[serde(default)]
    pub remote: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub repository_root: String,
    pub base: Option<String>,
    pub files: Vec<Change>,
    pub truncated: bool,
    pub revision: String,
    #[serde(default)]
    pub unchanged: bool,
}

impl Snapshot {
    pub fn index(&self, cwd: &str, path: &str) -> Option<usize> {
        if path.is_empty() || path == cwd {
            return (!self.files.is_empty()).then_some(0);
        }
        let in_root = paths::relative(&self.repository_root, path);
        let in_cwd = paths::relative(cwd, path);
        self.files
            .iter()
            .position(|file| file.path == in_root)
            .or_else(|| {
                self.files
                    .iter()
                    .position(|file| file.old_path.as_ref() == Some(&in_root))
            })
            .or_else(|| self.files.iter().position(|file| file.path == in_cwd))
    }
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub fingerprint: Option<String>,
    old_text: Option<String>,
    new_text: Option<String>,
    omitted: Option<String>,
}

pub enum Comparison {
    Text(DiffFile, std::sync::Arc<[DiffOp]>),
    Notice(&'static str),
}

impl Change {
    pub(crate) fn source(&self, side: DiffSide) -> Option<&str> {
        match side {
            DiffSide::Original => self.old_text.as_deref(),
            DiffSide::Modified => self.new_text.as_deref(),
        }
    }

    pub fn header_only(&self) -> Result<DiffFile> {
        let from = header(
            "a",
            self.old_path.as_deref().unwrap_or(&self.path),
            self.status == "added",
        );
        let to = header("b", &self.path, self.status == "deleted");
        DiffFile::parse(&format!("--- {from}\n+++ {to}\n"))?
            .pop()
            .ok_or_else(|| anyhow::anyhow!("Missing comparison header"))
    }

    pub fn compare(&self) -> Result<Comparison> {
        if let Some(reason) = &self.omitted {
            return Ok(Comparison::Notice(if reason == "binary" {
                "Binary file"
            } else {
                "File too large to compare"
            }));
        }
        let old = self.old_text.as_deref().unwrap_or_default();
        let new = self.new_text.as_deref().unwrap_or_default();
        if old == new {
            return Ok(Comparison::Notice(match self.status.as_str() {
                "renamed" => "File renamed without text changes",
                "added" => "Empty file added",
                "deleted" => "Empty file deleted",
                _ => "No text changes",
            }));
        }
        let from = header(
            "a",
            self.old_path.as_deref().unwrap_or(&self.path),
            self.status == "added",
        );
        let to = header("b", &self.path, self.status == "deleted");
        let changes = TextDiff::configure()
            .timeout(Duration::from_secs(2))
            .diff_lines(old, new);
        let patch = changes
            .unified_diff()
            .context_radius(old.len().max(new.len()))
            .header(&from, &to)
            .to_string();
        let file = DiffFile::parse(&patch)?
            .pop()
            .ok_or_else(|| anyhow::anyhow!("No diff to display"))?;
        Ok(Comparison::Text(
            file.with_language(language(&self.path)),
            changes.ops().into(),
        ))
    }
}

fn header(side: &str, path: &str, missing: bool) -> String {
    if missing {
        return "/dev/null".into();
    }
    let escaped = path
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t");
    format!("\"{side}/{escaped}\"")
}

pub fn language(path: &str) -> String {
    match paths::name(path) {
        "Dockerfile" => "dockerfile".into(),
        "Makefile" => "make".into(),
        _ => match paths::extension(path).as_str() {
            "rs" => "rust".into(),
            "js" | "mjs" | "cjs" => "javascript".into(),
            "ts" | "mts" | "cts" => "typescript".into(),
            "py" => "python".into(),
            "rb" => "ruby".into(),
            "sh" => "bash".into(),
            "md" | "mdx" => "markdown".into(),
            "yml" => "yaml".into(),
            "cs" => "csharp".into(),
            "" => "text".into(),
            ext => ext.into(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn comparison(status: &str, old: Option<&str>, new: Option<&str>) -> DiffFile {
        let file: Change = serde_json::from_value(json!({
            "path":"folder/odd \tpath\n--- target.rs", "status":status,
            "oldText":old,"newText":new
        }))
        .unwrap();
        let Comparison::Text(diff, _) = file.compare().unwrap() else {
            panic!("expected text")
        };
        diff
    }
    #[test]
    fn handles_absent_sides_and_unterminated_lines() {
        let file = comparison("added", None, Some("line\nlast"));
        assert_eq!((file.additions(), file.deletions()), (2, 0));
        assert!(file.original_path().is_none());
        assert!(file.path().ends_with("odd \tpath\n--- target.rs"));
        let file = comparison("deleted", Some("one"), None);
        assert_eq!((file.additions(), file.deletions()), (0, 1));
        assert!(file.modified_path().is_none());
        let file = comparison("modified", Some("a\r\nb\r\n"), Some("a\r\nc\r\n"));
        assert_eq!((file.additions(), file.deletions()), (1, 1));
    }
    #[test]
    fn chooses_renamed_paths_and_reports_omitted_files() {
        let snapshot:Snapshot=serde_json::from_value(json!({"repositoryRoot":"/repo","truncated":true,"revision":"r",
        "files":[{"path":"src/new.png","oldPath":"src/old.png","status":"renamed","omitted":"binary","oldText":null,"newText":null}]})).unwrap();
        assert_eq!(snapshot.index("/repo/src", "/repo/src/old.png"), Some(0));
        assert_eq!(snapshot.index("/repo", "/repo/missing"), None);
        assert!(matches!(
            snapshot.files[0].compare().unwrap(),
            Comparison::Notice("Binary file")
        ));
    }
    #[test]
    fn review_modes_use_the_machine_api() {
        assert_eq!(
            Scope::LastTurn.query("/repo", Some("x"), None),
            "/v1/fs/git/diff?path=%2Frepo&mode=lastTurn"
        );
        assert!(
            Scope::Branch
                .query("/", Some("feat/a&b"), Some("v?"))
                .ends_with("&base=feat%2Fa%26b&revision=v%3F")
        );
    }
}
