use super::{ActiveDraft, Attachments, LIMIT, Launcher, StagedFile};
use tokio::sync::oneshot;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Field {
    #[default]
    Opening,
    FollowUp,
}

impl Field {
    pub(super) fn files(self, draft: &ActiveDraft) -> &[StagedFile] {
        match self {
            Self::Opening => &draft.files,
            Self::FollowUp => &draft.next.files,
        }
    }

    pub(super) fn files_mut(self, draft: &mut ActiveDraft) -> &mut Vec<StagedFile> {
        match self {
            Self::Opening => &mut draft.files,
            Self::FollowUp => &mut draft.next.files,
        }
    }

    fn limit(self, draft: &ActiveDraft) -> usize {
        if draft.goal && self == Self::FollowUp {
            LIMIT.saturating_sub(draft.files.len())
        } else {
            LIMIT
        }
    }
}

impl Attachments {
    pub(in crate::launch) fn pending(&self) -> bool {
        self.staging() || self.picking || self.preview.is_some()
    }

    pub(in crate::launch) fn ready_for_chat(&mut self) -> Option<oneshot::Receiver<()>> {
        if !self.pending() {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        self.ready = Some(tx);
        Some(rx)
    }

    pub(super) fn resume_chat(&mut self) {
        if !self.pending()
            && let Some(sender) = self.ready.take()
        {
            let _ = sender.send(());
        }
    }
}

impl Launcher {
    pub(in crate::launch) fn staging_here(&self) -> bool {
        self.attachments
            .staging
            .as_ref()
            .is_some_and(|copy| copy.field == self.attachment_field())
    }

    pub(super) fn attachment_field(&self) -> Field {
        if self.following_active() {
            Field::FollowUp
        } else {
            Field::Opening
        }
    }

    pub(in crate::launch) fn supports_files(&self) -> bool {
        !self.runner_destination()
            && (!self.following_active()
                || self.draft.sandbox.is_none()
                || self.draft.identity.execution.is_some())
    }

    pub(in crate::launch) fn accepts_files(&self) -> bool {
        self.supports_files() && self.can_edit_files()
    }

    pub(super) fn can_edit_files(&self) -> bool {
        (!self.readonly() || self.writing_follow_up())
            && self
                .attachments
                .staging
                .as_ref()
                .is_none_or(|batch| batch.field == self.attachment_field())
    }

    pub(super) fn active_files(&self) -> &[StagedFile] {
        self.attachment_field().files(&self.draft)
    }

    pub(super) fn occupied(&self) -> usize {
        let field = self.attachment_field();
        field.files(&self.draft).len() + LIMIT - field.limit(&self.draft)
    }

    pub(in crate::launch) fn follow_up_too_large(&self) -> bool {
        self.draft.next.files.len() > Field::FollowUp.limit(&self.draft)
    }
}
