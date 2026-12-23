use crate::paths;
use desktop_core::{Client, ServerError, segment};
use gpui_component::input::Rope;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;

#[derive(Debug, Deserialize)]
pub struct Snapshot {
    pub content: Option<String>,
    pub version: String,
    pub writable: bool,
    pub reason: Option<String>,
    pub size: u64,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Read {
    Full(Snapshot),
    Conditional { unchanged: bool },
}

#[derive(Debug)]
pub enum Issue {
    Missing,
    Conflict(Snapshot),
    Failure(String),
}

impl From<anyhow::Error> for Issue {
    fn from(error: anyhow::Error) -> Self {
        if error
            .downcast_ref::<ServerError>()
            .is_some_and(|e| e.status == StatusCode::NOT_FOUND)
        {
            Self::Missing
        } else {
            Self::Failure(error.to_string())
        }
    }
}

pub async fn read(
    client: Client,
    path: String,
    version: Option<String>,
) -> Result<Option<Snapshot>, Issue> {
    let mut url = paths::fs("document", &path);
    if let Some(token) = version {
        url.push_str(&format!("&version={}", segment(&token)));
    }
    match client.get::<Read>(&url).await? {
        Read::Full(doc) => Ok(Some(doc)),
        Read::Conditional { unchanged: true } => Ok(None),
        _ => Err(Issue::Failure("Unexpected file response".into())),
    }
}

pub struct Save {
    text: Rope,
    version: Option<String>,
}

impl Save {
    pub async fn send(self, client: Client, path: String) -> Result<Snapshot, Issue> {
        let url = paths::fs("document", &path);
        let content = self.text.to_string();
        let result = match self.version {
            Some(version) => {
                client
                    .put(&url, &json!({"version":version,"content":content}))
                    .await
            }
            None => client.post(&url, &json!({"content":content})).await,
        };
        match result {
            Ok(snapshot) => Ok(snapshot),
            Err(err)
                if err
                    .downcast_ref::<ServerError>()
                    .is_some_and(|e| e.status == StatusCode::CONFLICT) =>
            {
                Err(Issue::Conflict(client.get(&url).await?))
            }
            Err(err) => Err(err.into()),
        }
    }
}

#[derive(Default)]
pub struct Buffer {
    pub base: Option<Snapshot>,
    pub issue: Option<Issue>,
    pub dirty: bool,
    pub saving: bool,
}

impl Buffer {
    pub fn editable(&self) -> bool {
        self.base
            .as_ref()
            .is_some_and(|s| s.writable && s.content.is_some())
    }

    pub fn version(&self) -> Option<String> {
        self.base.as_ref().map(|s| s.version.clone())
    }

    pub fn changed(&mut self, text: &Rope) {
        self.dirty = self
            .base
            .as_ref()
            .and_then(|s| s.content.as_deref())
            .is_some_and(|value| text != value);
    }

    /// Never let an older read clobber a successful save, or a concurrent edit.
    pub fn receive(
        &mut self,
        requested: Option<String>,
        result: Result<Option<Snapshot>, Issue>,
        text: &Rope,
    ) -> bool {
        if self.saving || requested != self.version() {
            return false;
        }
        let next = match result {
            Err(error) => {
                if !matches!(self.issue, Some(Issue::Conflict(_))) {
                    self.issue = Some(error);
                }
                return false;
            }
            Ok(None) => {
                if !self.dirty {
                    self.issue = None;
                }
                return false;
            }
            Ok(Some(next)) => next,
        };
        let same = next.content.as_deref().is_some_and(|value| text == value);
        if self.dirty && !same && requested.as_ref() != Some(&next.version) {
            self.issue = Some(Issue::Conflict(next));
            return false;
        }
        let replace = !self.dirty && !same;
        self.base = Some(next);
        self.issue = None;
        if same {
            self.dirty = false;
        }
        replace
    }

    pub fn resolve(&mut self, keep_edits: bool, text: &Rope) {
        if !matches!(self.issue, Some(Issue::Conflict(_))) {
            return;
        }
        if let Some(Issue::Conflict(latest)) = self.issue.take() {
            self.base = Some(latest);
            self.dirty = false;
            if keep_edits {
                self.changed(text);
            }
        }
    }

    pub fn begin(&mut self, text: &Rope, recreate: bool) -> Option<Save> {
        if self.saving || !self.editable() || matches!(self.issue, Some(Issue::Conflict(_))) {
            return None;
        }
        let missing = matches!(self.issue, Some(Issue::Missing));
        if missing != recreate || (!self.dirty && !recreate) {
            return None;
        }
        self.saving = true;
        Some(Save {
            text: text.clone(),
            version: if recreate { None } else { self.version() },
        })
    }

    pub fn finish(&mut self, result: Result<Snapshot, Issue>, current: &Rope) -> bool {
        self.saving = false;
        match result {
            Ok(saved) => {
                self.base = Some(saved);
                self.issue = None;
                self.changed(current);
                self.dirty
            }
            Err(issue) => {
                self.issue = Some(issue);
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn doc(value: &str) -> Snapshot {
        Snapshot {
            content: Some(value.into()),
            version: value.into(),
            size: value.len() as u64,
            writable: true,
            reason: None,
        }
    }
    fn edited() -> Buffer {
        let mut buffer = Buffer::default();
        assert!(buffer.receive(None, Ok(Some(doc("v1"))), &Rope::new()));
        buffer.changed(&Rope::from("v2"));
        buffer
    }
    #[test]
    fn edits_during_save_use_the_next_version_and_stale_reads_are_ignored() {
        let mut b = edited();
        let old = b.version();
        let first = b.begin(&Rope::from("v2"), false).unwrap();
        assert_eq!(first.version, old);
        let later = Rope::from("v3");
        assert!(b.begin(&later, false).is_none());
        assert!(b.finish(Ok(doc("v2")), &later));
        assert!(!b.receive(old, Ok(Some(doc("obsolete"))), &later));
        let next = b.begin(&later, false).unwrap();
        assert_eq!(next.version.as_deref(), Some("v2"));
        assert!(!b.finish(Ok(doc("v3")), &later));
        assert!(!b.dirty);
    }

    #[test]
    fn conflict_needs_an_explicit_resolution() {
        let mut b = edited();
        let text = Rope::from("local");
        assert!(!b.receive(b.version(), Ok(Some(doc("disk"))), &text));
        assert!(b.begin(&text, false).is_none());
        b.resolve(true, &text);
        assert_eq!(
            b.begin(&text, false).unwrap().version.as_deref(),
            Some("disk")
        );
        assert!(!b.finish(Err(Issue::Conflict(doc("new disk"))), &text));
        b.resolve(false, &text);
        assert!(!b.dirty);
        assert_eq!(b.version().as_deref(), Some("new disk"));
    }

    #[test]
    fn missing_files_require_recreate_and_identical_external_edits_settle() {
        let mut b = edited();
        let text = Rope::from("v2");
        b.receive(b.version(), Err(Issue::Missing), &text);
        assert!(b.begin(&text, false).is_none());
        assert!(b.begin(&text, true).unwrap().version.is_none());
        b.finish(Err(Issue::Failure("offline".into())), &text);
        assert!(!b.receive(b.version(), Ok(Some(doc("v2"))), &text));
        assert!(!b.dirty);
        assert!(b.issue.is_none());
    }
}
