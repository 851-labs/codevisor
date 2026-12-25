use super::{Launcher, Source};
use desktop_chat::{PickedFile, pick_attachments};
use desktop_ui::icon;
use gpui::{Anchor, Context, Window, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use std::sync::Arc;

impl Launcher {
    pub(in crate::launch) fn attach_button(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let owner = cx.weak_entity();
        Button::new("attach")
            .ghost()
            .xsmall()
            .size(px(26.))
            .rounded(px(13.))
            .accessibility_label("Attach")
            .tooltip("Attach")
            .child(icon(IconName::Plus, 14.).text_color(cx.theme().muted_foreground))
            .disabled(!self.accepts_files() || self.attachments.picking)
            .dropdown_menu_with_anchor(Anchor::BottomLeft, move |menu, _, _| {
                let choice = |label: &'static str, glyph: IconName, photos| {
                    let owner = owner.clone();
                    PopupMenuItem::new(label)
                        .icon(glyph)
                        .on_click(move |_, window, cx| {
                            let _ = owner.update(cx, |this, cx| this.attach(photos, window, cx));
                        })
                };
                menu.item(choice("Photos", IconName::Image, true))
                    .item(choice("Files", IconName::File, false))
            })
            .on_open_change(cx.listener(|this, open: &bool, _, cx| {
                if *open {
                    this.dismiss_commands(cx);
                }
            }))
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
