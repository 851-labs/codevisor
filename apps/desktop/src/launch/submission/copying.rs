#[cfg(test)]
mod tests;

use super::Launcher;
use crate::launch::{ActiveDraft, LaunchDraft, Target, pending::Slot};
use desktop_chat::composer::MAX_FILES;
use desktop_core::ConnectionId;
use gpui::{Context, Window};
use std::path::PathBuf;

pub(super) struct Opening {
    connection: ConnectionId,
    machine: String,
    storage: String,
    directory: PathBuf,
    slot: Option<Slot>,
    target: Target,
    draft: LaunchDraft,
}

impl Opening {
    pub(super) fn capture(active: &ActiveDraft, connection: ConnectionId) -> Option<Self> {
        let draft = active.saved()?;
        if draft.identity != active.identity || draft.files != active.files {
            return None;
        }
        Some(Self {
            connection,
            machine: active.machine.clone(),
            storage: active.storage.clone(),
            directory: active.store.attachments.clone(),
            slot: active.slot.clone(),
            target: active.target.clone(),
            draft,
        })
    }

    pub(super) fn matches(&self, active: &ActiveDraft, connection: ConnectionId) -> bool {
        self.connection == connection
            && self.machine == active.machine
            && self.storage == active.storage
            && self.directory == active.store.attachments
            && self.slot == active.slot
            && self.target == active.target
            && self.draft.identity == active.identity
            && active.owns_attachments()
            && active
                .saved()
                .is_some_and(|saved| Self::complete(&self.draft, saved))
    }

    fn complete(original: &LaunchDraft, mut saved: LaunchDraft) -> bool {
        saved.next.clone_from(&original.next);
        if original.expected_files.is_none() {
            return saved == *original;
        }
        let before = original.files.len();
        let total = saved.files.len();
        if original.expected_files != Some(total)
            || total <= before
            || total > MAX_FILES
            || saved
                .files
                .iter()
                .enumerate()
                .skip(before)
                .any(|(i, file)| saved.files[..i].iter().any(|other| other.id == file.id))
        {
            return false;
        }
        saved.files.truncate(before);
        saved == *original
    }
}

impl ActiveDraft {
    pub(in crate::launch) fn missing_files(&self, preparing: Option<usize>) -> bool {
        self.expected_files
            .is_some_and(|expected| preparing.unwrap_or(self.files.len()) < expected)
    }
}

impl Launcher {
    pub(super) fn opening_file_count(&self) -> Option<usize> {
        let pending = self.attachments.opening_copies()?;
        let total = self.draft.files.len().checked_add(pending)?;
        (total <= MAX_FILES
            && !self.draft.goal
            && !self.runner_destination()
            && !self.draft.identity.created())
        .then_some(total)
    }

    pub(in crate::launch) fn preparing_opening(&self) -> bool {
        self.attachments.opening.is_some()
    }

    pub(in crate::launch) fn cancel_opening(
        &mut self,
        id: uuid::Uuid,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.attachments.cancel_opening(id) {
            self.stop_sending();
            self.draft.expected_files = None;
            self.save_draft(cx);
            self.focus(window, cx);
            cx.notify();
        }
    }

    pub(super) fn wait_for_copies(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((opening, (id, ready))) =
            Opening::capture(&self.draft, self.client.connection_id())
                .zip(self.attachments.wait_for_opening())
        else {
            self.failed(
                anyhow::anyhow!("Reopen this draft to check its attachments."),
                window,
                cx,
            );
            return;
        };
        self.send_error = None;
        self.error = None;
        self.begin_following(window, cx);
        self.sending = Some(desktop_ui::run_in(
            window,
            cx,
            async move {
                ready.await?;
                Ok(())
            },
            move |this, result, window, cx| {
                if this.attachments.opening != Some(id) {
                    return;
                }
                this.stop_sending();
                if result.is_err()
                    || !opening.matches(&this.draft, this.client.connection_id())
                    || this.attachments.error.is_some()
                    || this.attachments.pending()
                    || !this.promotion.ready()
                    || !this.routed()
                    || this.runner_destination()
                    || !this.selection.ready()
                    || !this.can_submit(cx)
                {
                    this.failed(
                        anyhow::anyhow!(
                            "Check this draft and its attachments before trying again."
                        ),
                        window,
                        cx,
                    );
                    return;
                }
                this.draft.expected_files = None;
                this.save_draft(cx);
                this.open_chat(true, window, cx);
            },
        ));
        cx.notify();
    }
}
