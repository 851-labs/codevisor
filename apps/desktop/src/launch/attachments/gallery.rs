use super::{
    ActiveDraft, Attachments, Field, LIMIT, Launcher, Owner, Preview, Source,
    opening::OpeningPreview, thumbnail::Item,
};
use anyhow::ensure;
use desktop_transcript::{StagedAttachments, TranscriptPane};
use gpui::{App, Context, DismissEvent, Entity, Window, prelude::*};

impl Attachments {
    pub(in crate::launch) fn forget_preview(&mut self, file: &super::StagedFile, cx: &mut App) {
        self.loading.get_mut().remove(file);
        if let Some((_, Preview::Picture(image))) = self.previews.remove(file) {
            cx.drop_image(image, None);
        }
    }

    pub(in crate::launch) fn release(&mut self, cx: &mut App) {
        self.close_preview();
        for (_, (_, preview)) in self.previews.drain() {
            if let Preview::Picture(image) = preview {
                cx.drop_image(image, None);
            }
        }
    }

    fn close_preview(&mut self) {
        self.opening_preview = None;
        self.preview = None;
    }

    pub(super) fn close_opening_preview(&mut self) {
        if self.opening_preview.is_some() {
            self.close_preview();
        }
    }

    fn reserved(&self) -> usize {
        usize::from(self.staging()) + self.queued.len()
    }

    pub(super) fn slots(&self, staged: usize) -> usize {
        LIMIT.saturating_sub(staged).saturating_sub(self.reserved())
    }

    pub(super) fn fits(&self, staged: usize, additional: usize) -> bool {
        additional <= self.slots(staged)
    }
}

impl Field {
    pub(super) fn gallery(self, draft: &ActiveDraft, selected: usize) -> Option<StagedAttachments> {
        StagedAttachments::new(
            self.files(draft)
                .iter()
                .map(|file| draft.store.preview_file(file)),
            selected,
        )
    }
}

impl Launcher {
    pub(super) fn preview_attachment(
        &mut self,
        owner: &Owner,
        field: Field,
        expected: &Item,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_edit_files()
            || self.attachments.preview.is_some()
            || field != self.attachment_field()
            || !self.attachments.current(owner, &self.draft)
        {
            return;
        }
        let Some(selected) = expected.position(field.files(&self.draft)) else {
            return;
        };
        let Some(group) = field.gallery(&self.draft, selected) else {
            self.attachments.error = Some(expected.file.reattach_message());
            cx.notify();
            return;
        };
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
                    this.attachments.enqueue([Source::NamedImage(name, image)]);
                    this.stage_next(field, cx);
                    Ok(())
                })?
            })
        });
        self.present_preview(preview, None, window, cx);
    }

    pub(super) fn present_preview(
        &mut self,
        preview: Entity<TranscriptPane>,
        opening: Option<OpeningPreview>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.dismiss_commands(cx);
        cx.subscribe_in(
            &preview,
            window,
            |this, view, _: &DismissEvent, window, cx| {
                if this.attachments.preview.as_ref() == Some(view) {
                    let refocus =
                        this.focus.is_rendered(window) && this.opening_preview_current(cx);
                    this.attachments.close_preview();
                    this.attachments.resume_chat();
                    if refocus {
                        this.focus(window, cx);
                    }
                    cx.notify();
                }
            },
        )
        .detach();
        self.attachments.preview = Some(preview);
        self.attachments.opening_preview = opening;
        cx.notify();
    }
}
