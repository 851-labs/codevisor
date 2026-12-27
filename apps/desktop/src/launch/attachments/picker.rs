use super::{Launcher, Source};
use desktop_chat::{PickedFile, composer, pick_attachments};
use gpui::{Context, Window, prelude::*};
use std::sync::Arc;

impl Launcher {
    pub(in crate::launch) fn attach_button(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        composer::AttachButton::new(
            cx,
            !self.accepts_files() || self.attachments.picking,
            |this, open, cx| {
                if open {
                    this.dismiss_commands(cx);
                }
            },
            Self::attach,
        )
    }

    fn attach(&mut self, photos: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.accepts_files() || self.attachments.picking {
            return;
        }
        self.attachments.picking = true;
        let field = self.attachment_field();
        let owner = self.attachments.owner(&self.draft);
        let slot = self.draft.slot.as_ref().map(|slot| slot.id);
        let picker = pick_attachments(photos, self.drop_slots(), window, cx);
        cx.spawn_in(window, async move |weak, cx| {
            let result = picker.await;
            let _ = weak.update_in(cx, |this, window, cx| {
                if !Arc::ptr_eq(&this.attachments.session, &owner.session) {
                    return;
                }
                this.attachments.picking = false;
                if this.attachments.current(&owner, &this.draft)
                    && slot == this.draft.slot.as_ref().map(|slot| slot.id)
                    && field == this.attachment_field()
                    && this.accepts_files()
                {
                    match result {
                        Ok(Some(selection)) => {
                            let sources = selection
                                .items
                                .into_iter()
                                .map(|item| match item {
                                    PickedFile::File(path) => Source::File(path),
                                    PickedFile::Photo(name, image) => {
                                        Source::NamedImage(name, image)
                                    }
                                })
                                .collect();
                            this.queue_files(sources, cx);
                            if let Some(warning) = selection.warning {
                                this.attachments.error = Some(warning.into());
                            }
                            this.focus(window, cx);
                        }
                        Ok(None) => {}
                        Err(error) => this.attachments.error = Some(error.to_string()),
                    }
                }
                this.attachments.resume_chat();
                cx.notify();
            });
        })
        .detach();
    }
}
