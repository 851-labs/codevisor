use super::{
    Gallery, InspectorEvent,
    model::{Attachment, Media},
};
use crate::{clipboard, preview, transfer, widgets::tool};
use desktop_ui::{icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::menu::{ContextMenuExt, PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName as I;

const IMAGE_LIMIT: u64 = 24 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum FileAction {
    Preview,
    NewTab(String),
    Download,
    SaveAs,
    Copy,
    #[cfg(target_os = "macos")]
    Share(Option<EntityId>),
    ShowInChat,
}

impl FileAction {
    fn open(media: &Media, requested_tab: bool, allowed: bool) -> Self {
        if requested_tab
            && allowed
            && let Some(target) = media.target()
        {
            return Self::NewTab(target);
        }
        Self::Preview
    }
}

pub(super) struct FileMenu {
    owner: WeakEntity<Gallery>,
    media: Media,
    can_open_in_tab: bool,
    #[cfg(target_os = "macos")]
    preview: Option<EntityId>,
}

impl FileMenu {
    pub fn build(&self, mut menu: PopupMenu, tile: bool) -> PopupMenu {
        let item = |title: &'static str, glyph: I, action: FileAction| {
            let owner = self.owner.clone();
            let media = self.media.clone();
            PopupMenuItem::new(title)
                .icon(glyph)
                .on_click(move |_, window, cx| {
                    let _ = owner.update(cx, |gallery, cx| {
                        gallery.perform(action.clone(), &media, window, cx);
                    });
                })
        };
        if tile {
            menu = menu.item(item("Preview", I::Eye, FileAction::Preview));
        }
        if let action @ FileAction::NewTab(_) =
            FileAction::open(&self.media, true, self.can_open_in_tab)
        {
            menu = menu.item(item("Open in New Tab", I::ExternalLink, action));
        }
        if !menu.is_empty() {
            menu = menu.separator();
        }
        if tile {
            menu = menu.item(item("Download", I::Download, FileAction::Download));
        }
        let menu = menu
            .item(item("Save As…", I::Save, FileAction::SaveAs))
            .item(item("Copy", I::Copy, FileAction::Copy));
        #[cfg(target_os = "macos")]
        let menu = menu.item(item("Share…", I::Share, FileAction::Share(self.preview)));
        menu.separator().item(item(
            "Show in Chat",
            I::MessageSquare,
            FileAction::ShowInChat,
        ))
    }
}

impl Gallery {
    pub(super) fn file_menu(&self, media: &Media, cx: &Context<Self>) -> FileMenu {
        FileMenu {
            owner: cx.weak_entity(),
            media: media.clone(),
            can_open_in_tab: self.can_open_in_tab,
            #[cfg(target_os = "macos")]
            preview: self.showing_media().map(|(id, _)| id),
        }
    }

    pub(super) fn tile_actions(
        &self,
        tile: Stateful<Div>,
        media: &Media,
        cx: &Context<Self>,
    ) -> AnyElement {
        let menu = self.file_menu(media, cx);
        let media = media.clone();
        tile.on_click(cx.listener(move |this, event: &ClickEvent, window, cx| {
            if !event.standard_click() {
                return;
            }
            cx.stop_propagation();
            let action = FileAction::open(
                &media,
                event.modifiers().secondary(cx),
                this.can_open_in_tab,
            );
            this.perform(action, &media, window, cx);
        }))
        .context_menu(move |popup, _, _| menu.build(popup, true))
        .into_any_element()
    }

    pub(super) fn perform(
        &mut self,
        action: FileAction,
        media: &Media,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let name = &media.attachment.name;
        match action {
            FileAction::Preview => self.present(media, window, cx),
            FileAction::NewTab(target) => {
                if self.can_open_in_tab {
                    self.dismiss(window, cx);
                    cx.emit(InspectorEvent::OpenFile(target));
                } else {
                    self.present(media, window, cx);
                }
            }
            FileAction::ShowInChat => {
                self.dismiss(window, cx);
                cx.emit(InspectorEvent::OpenSession(media.session_id.clone()));
            }
            FileAction::Download => {
                transfer::download_original(self.client.clone(), media.url(), name, window, cx)
            }
            FileAction::SaveAs => {
                transfer::download(
                    self.client.clone(),
                    media.url(),
                    name,
                    cx,
                    |this, result, cx| {
                        this.transfer_error =
                            transfer::reveal(result, cx).map(|e| format!("Unable to save. {e}"));
                    },
                );
            }
            FileAction::Copy => self.copy_media(media, cx),
            #[cfg(target_os = "macos")]
            FileAction::Share(preview) => {
                let selected = media.clone();
                let current = move |gallery: &Self, window: &Window, _: &App| {
                    gallery.focus.is_rendered(window)
                        && gallery.showing_media() == preview.map(|id| (id, &selected))
                        && gallery
                            .page
                            .items
                            .iter()
                            .any(|item| matches!(item, super::Item::Media(m) if *m == selected))
                };
                if current(self, window, cx) && media.target().is_some() {
                    desktop_media::sharing::remote(
                        self.client.clone(),
                        media.url(),
                        name,
                        current,
                        window,
                        cx,
                    );
                }
            }
        }
    }

    fn copy_media(&mut self, media: &Media, cx: &mut Context<Self>) {
        self.copying = None;
        self.transfer_error = None;
        cx.notify();
        let file = &media.attachment;
        let client = self.client.clone();
        let url = media.url();
        let Some(format) = clipboard_format(file) else {
            let item = clipboard::Item::file(url, &file.name);
            clipboard::copy(client, vec![item], cx, |this, error| {
                this.transfer_error = error
            });
            return;
        };

        clipboard::invalidate(cx);
        let generation = clipboard::generation(cx);
        let work = async move {
            let response = preview::fetch(&client, &url).await?;
            let bytes = preview::bytes(response, IMAGE_LIMIT).await?;
            anyhow::ensure!(!bytes.is_empty(), "Empty image");
            Ok(Image::from_bytes(format, bytes))
        };
        self.copying = Some(desktop_ui::run(cx, work, move |this, result, cx| {
            this.copying = None;
            if clipboard::generation(cx) != generation {
                return;
            }
            match result {
                Ok(image) => cx.write_to_clipboard(image.into()),
                Err(error) => this.transfer_error = Some(format!("Unable to copy image. {error}")),
            }
        }));
    }

    pub(super) fn transfer_notice(&self, cx: &Context<Self>) -> Option<Div> {
        let error = self.transfer_error.clone()?;
        Some(
            row()
                .w_full()
                .flex_none()
                .px(px(10.))
                .gap(px(6.))
                .child(icon(I::CircleAlert, 14.))
                .child(
                    muted(error, cx)
                        .flex_1()
                        .min_w_0()
                        .text_size(px(12.))
                        .line_clamp(2),
                )
                .child(
                    tool("dismiss-transfer", I::X, "Dismiss", cx).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.transfer_error = None;
                            cx.notify();
                        },
                    )),
                ),
        )
    }
}

fn clipboard_format(file: &Attachment) -> Option<ImageFormat> {
    if cfg!(target_os = "linux") || file.size_bytes > IMAGE_LIMIT {
        return None;
    }
    let mime = file
        .mime_type
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase();
    match mime.as_str() {
        "image/png" | "image/jpeg" | "image/jpg" | "image/webp" | "image/gif" => {
            ImageFormat::from_mime_type(&mime)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{FileAction, Media};
    use serde_json::json;

    #[test]
    fn modified_click_routes_an_attachment_only_when_a_new_tab_is_available() {
        let mut clip: Media = serde_json::from_value(json!({
            "attachment": {
                "fileId": "id 1",
                "name": "clip",
                "mimeType": "video/quicktime",
                "sizeBytes": 50
            },
            "sessionId": "s"
        }))
        .unwrap();
        assert_eq!(FileAction::open(&clip, false, true), FileAction::Preview);
        assert_eq!(FileAction::open(&clip, true, false), FileAction::Preview);
        assert_eq!(
            FileAction::open(&clip, true, true),
            FileAction::NewTab("https://attachments.codevisor.invalid/id%201?name=clip.mov".into())
        );
        clip.attachment.file_id = "invalid/id".into();
        assert_eq!(FileAction::open(&clip, true, true), FileAction::Preview);
    }
}
