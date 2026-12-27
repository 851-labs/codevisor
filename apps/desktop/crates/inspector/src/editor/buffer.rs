use super::{Buffer, Issue, Rope};
use crate::{document::Snapshot, drafts::Draft};
use gpui_component::input::InputEdit;

#[derive(Default)]
pub(super) struct SharedBuffer {
    pub buffer: Buffer,
    pub text: Rope,
    pub revision: u64,
    pub edits: Vec<InputEdit>,
    pub(super) seen: bool,
}

impl SharedBuffer {
    pub fn has_text(&self) -> bool {
        self.buffer
            .base
            .as_ref()
            .is_some_and(|s| s.content.is_some())
    }

    pub fn restore(&mut self, draft: Draft) {
        self.buffer.recover(draft.base, &draft.text);
        self.replace(draft.text);
    }

    pub fn edit(&mut self, text: Rope, edits: &[(InputEdit, Rope)]) {
        self.buffer.changed(&text);
        self.replace(text);
        self.edits.extend(edits.iter().map(|(edit, _)| *edit));
    }

    pub fn retarget(&mut self, path: &str, media: bool) {
        self.seen = false;
        if media && !self.buffer.dirty {
            self.buffer = Buffer::default();
            self.replace(Rope::new());
        } else {
            self.buffer.retarget(path);
        }
    }

    pub fn retry_missing(&self) -> bool {
        self.buffer.base.is_some()
            && (!matches!(self.buffer.issue, Some(Issue::Missing))
                || self.seen && !self.buffer.dirty)
    }

    pub fn receive(
        &mut self,
        version: Option<String>,
        response: Result<Option<Snapshot>, Issue>,
        retried_missing: bool,
    ) -> bool {
        if self.buffer.saving || version != self.buffer.version() {
            return false;
        }
        let deleted = retried_missing
            && self.seen
            && !self.buffer.dirty
            && matches!(response, Err(Issue::Missing));
        if response.is_ok() {
            self.seen = true;
        } else if deleted {
            self.seen = false;
        }
        let was_text = self.has_text();
        let replace = self.buffer.receive(version, response, &self.text);
        if replace || was_text != self.has_text() {
            self.install(was_text);
        }
        deleted
    }

    pub fn finish(&mut self, result: Result<Snapshot, Issue>) -> bool {
        self.seen |= result.is_ok();
        self.buffer.finish(result, &self.text)
    }

    pub fn resolve(&mut self, keep: bool) {
        let was_text = self.has_text();
        self.buffer.resolve(keep, &self.text);
        if !keep {
            self.install(was_text);
        }
    }

    fn install(&mut self, was_text: bool) {
        let value = self
            .buffer
            .base
            .as_ref()
            .and_then(|s| s.content.as_deref())
            .unwrap_or_default();
        if was_text != self.has_text() || self.text != value {
            self.replace(Rope::from(value));
        }
    }

    fn replace(&mut self, text: Rope) {
        self.edits.clear();
        self.text = text;
        self.revision = self.revision.wrapping_add(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disk(text: &str) -> Snapshot {
        Snapshot {
            path: "/work/file".into(),
            content: Some(text.into()),
            size: text.len() as u64,
            version: format!("revision-{text}"),
            writable: true,
            reason: None,
        }
    }

    fn opened() -> SharedBuffer {
        let mut file = SharedBuffer::default();
        assert!(!file.receive(None, Ok(Some(disk("original"))), false));
        file
    }

    #[test]
    fn a_matching_revision_cannot_autosave_another_machines_failed_edit() -> std::io::Result<()> {
        use crate::InspectorProfile;

        let dir = tempfile::tempdir()?;
        let path = "/work/file";
        let legacy = InspectorProfile::new(dir.path(), "server")?;
        let mut previous = opened();
        previous.edit(Rope::from("private edit"), &[]);
        previous.buffer.begin(&previous.text, false).unwrap();
        previous.finish(Err(Issue::Failure("offline".into())));
        legacy.draft(path).capture(&previous.buffer, &previous.text);
        legacy.shutdown()?;

        let connect = || InspectorProfile::for_owner(dir.path(), "new instance", "server", || true);
        let profile = connect()?;
        let file = profile.draft(path);
        assert!(file.legacy_backup().is_some());
        let mut current = SharedBuffer::default();
        if let Some(draft) = file.load()? {
            current.restore(draft);
        }
        assert_eq!(current.text.len(), 0);
        assert!(current.buffer.version().is_none());
        current.receive(current.buffer.version(), Ok(Some(disk("original"))), false);
        assert_eq!(current.text, "original");
        assert!(!current.buffer.can_autosave());
        assert!(current.buffer.begin(&current.text, false).is_none());
        current.edit(Rope::from("new edit"), &[]);
        assert!(current.buffer.can_autosave());
        file.capture(&current.buffer, &current.text);
        profile.shutdown()?;

        let connected = connect()?;
        let file = connected.draft(path);
        assert!(file.legacy_backup().is_some());
        let mut reopened = SharedBuffer::default();
        reopened.restore(file.load()?.unwrap());
        assert_eq!(reopened.text, "new edit");
        assert!(!reopened.buffer.can_autosave());
        reopened.receive(
            reopened.buffer.version(),
            Ok(Some(disk("changed elsewhere"))),
            false,
        );
        assert!(matches!(reopened.buffer.issue, Some(Issue::Conflict(_))));
        assert!(reopened.buffer.begin(&reopened.text, false).is_none());
        Ok(())
    }

    #[test]
    fn returning_to_a_changed_file_replaces_clean_text_and_preserves_local_edits() {
        let mut file = opened();
        let version = file.buffer.version();
        file.receive(version, Ok(Some(disk("updated"))), false);
        assert_eq!(file.text, "updated");
        let version = file.buffer.version();
        file.edit(Rope::from("local"), &[]);
        file.receive(version, Ok(Some(disk("remote"))), false);
        assert_eq!(file.text, "local");
        assert!(!file.buffer.can_autosave());
        assert!(matches!(file.buffer.issue, Some(Issue::Conflict(_))));
    }

    #[test]
    fn a_read_started_before_resigning_never_replaces_a_newer_save() {
        let mut file = opened();
        let version = file.buffer.version();
        file.edit(Rope::from("saved"), &[]);
        assert!(file.buffer.begin(&file.text, false).is_some());
        file.receive(version.clone(), Ok(Some(disk("stale"))), false);
        assert_eq!(file.text, "saved");
        file.finish(Ok(disk("saved")));
        file.receive(version, Ok(Some(disk("stale"))), false);
        assert_eq!(file.text, "saved");
        file.receive(file.buffer.version(), Ok(Some(disk("later"))), false);
        assert_eq!(file.text, "later");
    }

    #[test]
    fn only_a_confirmed_deletion_of_a_seen_path_requests_close_once() {
        let mut file = SharedBuffer::default();
        assert!(!file.retry_missing());
        assert!(!file.receive(None, Err(Issue::Missing), false));
        assert!(!file.receive(None, Ok(Some(disk("original"))), false));

        let version = file.buffer.version();
        assert!(file.retry_missing());
        assert!(!file.receive(version.clone(), Ok(None), true));
        assert!(!file.receive(version.clone(), Err(Issue::Failure("offline".into())), true));
        assert!(!file.receive(version.clone(), Err(Issue::Missing), false));
        assert!(file.retry_missing());
        assert!(file.receive(version.clone(), Err(Issue::Missing), true));
        assert!(!file.retry_missing());
        assert!(!file.receive(version.clone(), Err(Issue::Missing), true));
        assert!(!file.receive(version.clone(), Ok(Some(disk("back"))), false));
        assert!(!file.receive(version, Err(Issue::Missing), true));
        assert!(file.receive(file.buffer.version(), Err(Issue::Missing), true));
    }

    #[test]
    fn a_draft_or_renamed_snapshot_is_not_evidence_the_path_was_seen() {
        let mut file = SharedBuffer::default();
        file.restore(Draft {
            text: Rope::from("original"),
            base: disk("original").into(),
        });
        assert!(!file.receive(file.buffer.version(), Err(Issue::Missing), true));
        let mut file = opened();
        file.retarget("/work/other", false);
        assert!(!file.receive(file.buffer.version(), Err(Issue::Missing), true));
    }

    #[test]
    fn an_edit_during_the_deletion_grace_period_survives_restore_and_later_edits() {
        let mut file = opened();
        let retry = file.retry_missing();
        let version = file.buffer.version();
        file.edit(Rope::from("first pane"), &[]);
        assert!(!file.receive(version, Err(Issue::Missing), retry));
        assert_eq!(file.text, "first pane");
        assert!(!file.buffer.can_autosave());
        assert!(file.buffer.begin(&file.text, true).is_some());
        file.edit(Rope::from("second pane"), &[]);
        assert!(!file.buffer.can_save(true));
        assert!(file.finish(Ok(disk("first pane"))));
        assert_eq!(file.text, "second pane");
        assert_eq!(
            file.buffer.version().as_deref(),
            Some("revision-first pane")
        );
        assert!(file.buffer.begin(&file.text, false).is_some());
        assert!(!file.finish(Ok(disk("second pane"))));
        assert!(!file.buffer.dirty);
    }

    #[test]
    fn only_text_replacements_invalidate_other_editors() {
        let mut file = opened();
        file.edit(Rope::from("local"), &[]);
        let editing = file.revision;
        assert!(!file.receive(file.buffer.version(), Ok(Some(disk("remote"))), true));
        assert_eq!(file.revision, editing);
        assert_eq!(file.text, "local");
        file.resolve(false);
        assert_ne!(file.revision, editing);
        assert_eq!(file.text, "remote");
        let settled = file.revision;
        assert!(!file.receive(file.buffer.version(), Ok(Some(disk("remote"))), true));
        assert_eq!(file.revision, settled);
    }
}
