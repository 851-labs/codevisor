use super::*;

#[derive(Default)]
pub(super) struct Rename {
    pub generation: u64,
    phase: Phase,
    next: Option<DraftFile>,
}

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    WaitingForSave,
    Moving,
}

impl Rename {
    pub fn pending(&self) -> bool {
        !matches!(self.phase, Phase::Idle) || self.next.is_some()
    }
}

impl SharedDocument {
    pub(crate) fn follow_rename(
        &mut self,
        location: Location,
        draft: Option<DraftFile>,
        cx: &mut Context<Self>,
    ) {
        if self.location.path == location.path {
            return;
        }
        if self.content.buffer.saving {
            self.rename.phase = Phase::WaitingForSave;
        }
        self.rename.generation = self.rename.generation.wrapping_add(1);
        self.loading = None;
        self.debounce = None;
        self.backup_work = None;
        self.legacy_backup = None;
        self.location = location;
        self.content
            .retarget(&self.location.path, self.media().is_some());
        self.rename.next = draft;
        self.move_backup(cx);
        cx.notify();
    }

    pub(super) fn resume_after_save(&mut self, cx: &mut Context<Self>) {
        if matches!(self.rename.phase, Phase::WaitingForSave) {
            self.rename.phase = Phase::Idle;
            self.move_backup(cx);
            cx.notify();
        }
    }

    pub(super) fn move_backup(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.rename.phase, Phase::Idle) {
            return;
        }
        let (Some(old), Some(next)) = (self.draft.clone(), self.rename.next.take()) else {
            self.resume_document(cx);
            return;
        };
        self.rename.phase = Phase::Moving;
        self.backup_error = None;
        let document = cx.entity();
        cx.spawn(async move |_, cx| {
            let destination = next.clone();
            let result = tokio::task::spawn_blocking(move || old.relocate(&destination)).await;
            document.update(cx, |this, cx| {
                this.rename.phase = Phase::Idle;
                if matches!(result, Ok(Ok(()))) {
                    this.draft = Some(next);
                    this.move_backup(cx);
                } else {
                    this.rename.next.get_or_insert(next);
                    this.backup_error = Some("Couldn’t move the local backup. Autosave is paused to protect your drafts.");
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn resume_document(&mut self, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        if self.content.buffer.base.is_none() {
            self.restore(cx);
        } else {
            self.refresh(cx);
        }
    }
}
