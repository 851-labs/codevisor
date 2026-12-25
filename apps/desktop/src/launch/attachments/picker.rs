use super::Launcher;
use desktop_ui::icon;
use gpui::{Anchor, Context, PathPromptOptions, Window, prelude::*, px};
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
        let paths = desktop_ui::prompt_for_paths(
            cx,
            PathPromptOptions {
                files: true,
                directories: false,
                multiple: true,
                prompt: Some(
                    if photos {
                        "Attach Photos"
                    } else {
                        "Attach Files"
                    }
                    .into(),
                ),
            },
        );
        cx.spawn_in(window, async move |weak, cx| {
            let result = paths.await;
            let _ = weak.update_in(cx, |this, window, cx| {
                if !Arc::ptr_eq(&this.attachments.session, &owner.session) {
                    return;
                }
                this.attachments.picking = false;
                if this.attachments.current(&owner, &this.draft)
                    && slot == this.draft.slot.as_ref().map(|slot| slot.id)
                    && field == this.attachment_field()
                    && this.accepts_files()
                    && let Ok(result) = result
                {
                    match result {
                        Ok(Some(paths)) => {
                            let (valid, rejected): (Vec<_>, Vec<_>) = paths
                                .into_iter()
                                .partition(|path| !photos || desktop_chat::is_photo(path));
                            this.add_files(valid, window, cx);
                            if !rejected.is_empty() {
                                this.attachments.error = Some(
                                    "Choose an image or use Files to attach other items.".into(),
                                );
                            }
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
