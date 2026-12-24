use crate::paths;
use desktop_core::{Client, ServerError, segment};
use gpui_component::input::Rope;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{sync::Arc, time::Duration};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Snapshot {
    #[serde(default)]
    pub path: String,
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
    retry_missing: bool,
) -> Result<Option<Snapshot>, Issue> {
    let mut url = paths::fs("document", &path);
    if let Some(token) = &version {
        url.push_str(&format!("&version={}", segment(token)));
    }
    let mut result = client.get::<Read>(&url).await.map_err(Issue::from);
    if matches!(result, Err(Issue::Missing)) && retry_missing {
        tokio::time::sleep(Duration::from_secs(1)).await;
        result = client.get(&url).await.map_err(Issue::from);
    }
    match result? {
        Read::Full(doc) => Ok(Some(doc)),
        Read::Conditional { unchanged: true } => Ok(None),
        _ => Err(Issue::Failure("Unexpected file response".into())),
    }
}

pub struct Save {
    text: Rope,
    version: Option<String>,
}

pub(crate) async fn verify_write(client: &Client) -> anyhow::Result<()> {
    if client.is_runner() {
        client.verify_runner().await?;
    }
    Ok(())
}

impl Save {
    pub async fn send(self, client: Client, path: String) -> Result<Snapshot, Issue> {
        verify_write(&client)
            .await
            .map_err(|error| Issue::Failure(error.to_string()))?;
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
    pub base: Option<Arc<Snapshot>>,
    checking_draft: bool,
    pub issue: Option<Issue>,
    pub dirty: bool,
    pub saving: bool,
}

impl Buffer {
    pub fn retarget(&mut self, path: &str) {
        self.saving = false;
        self.issue = None;
        self.checking_draft = self.base.is_some();
        if let Some(base) = &mut self.base {
            Arc::make_mut(base).path = path.to_owned();
        }
    }

    pub fn recover(&mut self, base: Arc<Snapshot>, text: &Rope) -> bool {
        self.base = Some(base);
        self.checking_draft = true;
        self.changed(text)
    }

    pub fn conditional_version(&self) -> Option<String> {
        if self.checking_draft || self.issue.is_some() || !self.editable() {
            return None;
        }
        self.version()
    }

    pub fn can_save(&self, recreate: bool) -> bool {
        if self.saving || !self.editable() {
            return false;
        }
        match self.issue {
            Some(Issue::Conflict(_)) => false,
            Some(Issue::Missing) => recreate,
            _ => !recreate && self.dirty && !self.checking_draft,
        }
    }

    pub fn can_autosave(&self) -> bool {
        self.issue.is_none() && self.can_save(false)
    }

    pub fn editable(&self) -> bool {
        self.base
            .as_ref()
            .is_some_and(|s| s.writable && s.content.is_some())
    }

    pub fn version(&self) -> Option<String> {
        self.base.as_ref().map(|s| s.version.clone())
    }

    pub fn changed(&mut self, text: &Rope) -> bool {
        let was_dirty = self.dirty;
        self.dirty = self
            .base
            .as_ref()
            .and_then(|s| s.content.as_deref())
            .is_some_and(|value| text != value);
        !was_dirty && self.dirty
    }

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
                if matches!(error, Issue::Missing)
                    || !matches!(self.issue, Some(Issue::Conflict(_) | Issue::Missing))
                {
                    self.issue = Some(error);
                }
                return false;
            }
            Ok(None) => {
                self.checking_draft = false;
                self.issue = None;
                return false;
            }
            Ok(Some(next)) => next,
        };
        self.checking_draft = false;
        let same = next.content.as_deref().is_some_and(|value| text == value);
        if self.dirty && !same && requested.as_ref() != Some(&next.version) {
            self.issue = Some(Issue::Conflict(next));
            return false;
        }
        let replace = !self.dirty && !same;
        self.base = Some(Arc::new(next));
        self.issue = None;
        if same {
            self.dirty = false;
        }
        replace
    }

    pub fn resolve(&mut self, keep_edits: bool, text: &Rope) {
        let Some(Issue::Conflict(latest)) = &self.issue else {
            return;
        };
        if keep_edits && (!latest.writable || latest.content.is_none()) {
            return;
        }
        if let Some(Issue::Conflict(latest)) = self.issue.take() {
            self.checking_draft = false;
            self.base = Some(Arc::new(latest));
            self.dirty = false;
            if keep_edits {
                self.changed(text);
            }
        }
    }

    pub fn begin(&mut self, text: &Rope, recreate: bool) -> Option<Save> {
        if !self.can_save(recreate) {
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
                self.checking_draft = false;
                self.base = Some(Arc::new(saved));
                self.issue = None;
                self.changed(current);
                self.dirty
            }
            Err(Issue::Conflict(latest)) => {
                if latest
                    .content
                    .as_deref()
                    .is_some_and(|text| current == text)
                {
                    self.checking_draft = false;
                    self.base = Some(Arc::new(latest));
                    self.dirty = false;
                    self.issue = None;
                } else {
                    self.issue = Some(Issue::Conflict(latest));
                }
                false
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
            path: "/file".into(),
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
    fn rename_rechecks_the_destination_before_saving_in_flight_edits() {
        let mut buffer = edited();
        let text = Rope::from("v2");
        assert!(buffer.begin(&text, false).is_some());
        buffer.retarget("/renamed");
        assert_eq!(buffer.base.as_ref().unwrap().path, "/renamed");
        assert!(buffer.dirty && !buffer.saving);
        assert!(buffer.conditional_version().is_none());
        assert!(buffer.begin(&text, false).is_none());
        let mut moved = doc("v1");
        moved.path = "/renamed".into();
        assert!(!buffer.receive(buffer.version(), Ok(Some(moved)), &text));
        assert!(buffer.can_autosave());

        buffer.retarget("/again");
        assert!(!buffer.receive(buffer.version(), Ok(Some(doc("other"))), &text));
        assert!(matches!(buffer.issue, Some(Issue::Conflict(_))));
        assert!(buffer.dirty && !buffer.can_autosave());
    }

    #[test]
    fn recovering_an_edit_pins_the_preview_before_checking_the_machine() {
        let mut buffer = Buffer::default();
        let text = Rope::from("draft");
        assert!(buffer.recover(Arc::new(doc("disk")), &text));
        assert!(!buffer.changed(&text));
        assert!(!buffer.can_save(false));
        assert!(!buffer.can_autosave());
        assert!(!Buffer::default().recover(Arc::new(doc("disk")), &Rope::from("disk")));
    }

    #[test]
    fn save_can_retry_an_unsaved_edit_without_restarting_autosave() {
        let mut buffer = edited();
        let text = Rope::from("v2");
        assert!(buffer.can_save(false));
        buffer.begin(&text, false).unwrap();
        assert!(!buffer.can_save(false));
        buffer.finish(Err(Issue::Failure("offline".into())), &text);
        assert!(!buffer.can_autosave());
        assert!(buffer.can_save(false));
        let retry = buffer.begin(&text, false).unwrap();
        assert_eq!(retry.version.as_deref(), Some("v1"));
        buffer.finish(Ok(doc("v2")), &text);
        assert!(!buffer.can_save(false));
    }

    #[test]
    fn only_the_first_edit_of_a_clean_preview_requests_a_pin() {
        let mut buffer = Buffer::default();
        let original = Rope::from("disk");
        buffer.receive(None, Ok(Some(doc("disk"))), &original);
        assert!(!buffer.changed(&original));
        assert!(buffer.changed(&Rope::from("first")));
        assert!(!buffer.changed(&Rope::from("second")));
        assert!(!buffer.changed(&original));
        assert!(buffer.changed(&Rope::from("new edit")));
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

    #[test]
    fn returning_to_the_original_revision_unblocks_unsaved_edits() {
        let mut buffer = edited();
        let local = Rope::from("v2");
        buffer.receive(buffer.version(), Ok(Some(doc("remote"))), &local);
        buffer.receive(buffer.version(), Ok(None), &local);
        assert!(buffer.begin(&local, false).is_some());
    }

    #[test]
    fn a_save_conflict_with_identical_contents_settles_without_an_overwrite() {
        let mut buffer = edited();
        let local = Rope::from("v2");
        buffer.begin(&local, false).unwrap();
        assert!(!buffer.finish(Err(Issue::Conflict(doc("v2"))), &local));
        assert!(!buffer.dirty);
        assert!(buffer.issue.is_none());
    }

    #[test]
    fn a_deleted_conflicting_file_cannot_be_overwritten_with_the_stale_version() {
        let mut buffer = edited();
        let local = Rope::from("v2");
        buffer.receive(buffer.version(), Ok(Some(doc("remote"))), &local);
        buffer.receive(buffer.version(), Err(Issue::Missing), &local);
        assert!(buffer.begin(&local, true).unwrap().version.is_none());
    }
}
