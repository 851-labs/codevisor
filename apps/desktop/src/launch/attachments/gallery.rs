use super::{Attachments, LIMIT, Launcher, Owner, Preview, Source, thumbnail::Item};
use anyhow::ensure;
use desktop_transcript::StagedAttachments;
use gpui::{App, Context, DismissEvent, Window, prelude::*};

impl Attachments {
    pub(in crate::launch) fn forget_preview(&mut self, file: &super::StagedFile, cx: &mut App) {
        self.loading.get_mut().remove(file);
        if let Some((_, Preview::Picture(image))) = self.previews.remove(file) {
            cx.drop_image(image, None);
        }
    }

    pub(in crate::launch) fn release(&mut self, cx: &mut App) {
        for (_, (_, preview)) in self.previews.drain() {
            if let Preview::Picture(image) = preview {
                cx.drop_image(image, None);
            }
        }
    }

    fn reserved(&self) -> usize {
        self.staging.as_ref().map_or(0, |batch| batch.count) + self.queued.len()
    }

    pub(super) fn slots(&self, staged: usize) -> usize {
        LIMIT.saturating_sub(staged).saturating_sub(self.reserved())
    }

    pub(super) fn fits(&self, staged: usize, additional: usize) -> bool {
        additional <= self.slots(staged)
    }
}

impl Launcher {
    pub(super) fn preview_attachment(
        &mut self,
        owner: &Owner,
        expected: &Item,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_edit_files()
            || self.attachments.preview.is_some()
            || !self.attachments.current(owner, &self.draft)
        {
            return;
        }
        let Some(selected) = expected.position(self.active_files()) else {
            return;
        };
        let field = self.attachment_field();
        let files = self
            .active_files()
            .iter()
            .map(|item| self.draft.store.preview_file(item));
        let Some(group) = StagedAttachments::new(files, selected) else {
            self.attachments.error = Some(expected.file.reattach_message());
            cx.notify();
            return;
        };
        self.dismiss_commands(cx);
        let launcher = cx.weak_entity();
        let owner = owner.clone();
        let preview = cx.new(|cx| {
            let id = cx.entity_id();
            let view = group.into_view(self.client.clone(), window, cx);
            if self.runner_destination() {
                return view;
            }
            view.with_add_markup(move |name, image, window, cx| {
                launcher.update(cx, |this, cx| {
                    ensure!(
                        this.attachments
                            .preview
                            .as_ref()
                            .is_some_and(|preview| preview.entity_id() == id)
                            && this.attachments.current(&owner, &this.draft)
                            && this.focus.is_rendered(window)
                            && field == this.attachment_field()
                            && (!this.busy() || this.following_active())
                            && this.supports_files(),
                        "Reopen the draft to add this image."
                    );
                    ensure!(
                        this.attachments.fits(this.occupied(), 1),
                        "Attach up to {LIMIT} files per message."
                    );
                    this.attachments.error = None;
                    this.attachments
                        .queued
                        .push(Source::NamedImage(name, image));
                    this.stage_next(field, cx);
                    Ok(())
                })?
            })
        });
        cx.subscribe_in(
            &preview,
            window,
            |this, view, _: &DismissEvent, window, cx| {
                if this.attachments.preview.as_ref() == Some(view) {
                    this.attachments.preview = None;
                    this.attachments.resume_chat();
                    this.focus(window, cx);
                    cx.notify();
                }
            },
        )
        .detach();
        self.attachments.preview = Some(preview);
        cx.notify();
    }
}
