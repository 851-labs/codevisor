pub(crate) use crate::attachment::{File, Visual};
use crate::{
    TranscriptEvent, TranscriptPane,
    api::Attachment,
    pictures::{Source, Thumbnails, inline_image},
    viewer::Viewer,
};

use desktop_ui::{column, icon, row};
use gpui::{ClipboardItem, Context, Div, Entity, Window, div, img, prelude::*, px};
use gpui_component::{
    ActiveTheme, IconName, Sizable,
    menu::{ContextMenuExt, PopupMenuItem},
    spinner::Spinner,
};
use percent_encoding::percent_decode_str;
use url::Url;

pub(crate) const ATTACHMENTS: &str = "https://attachments.codevisor.invalid/";

pub(crate) struct Media {
    pub thumbnails: Entity<Thumbnails>,
    pub viewer: Option<Viewer>,
    pub error: Option<String>,
}

impl Media {
    pub fn new(client: desktop_core::Client, cx: &mut Context<TranscriptPane>) -> Self {
        Self {
            thumbnails: Thumbnails::new(client, cx),
            viewer: None,
            error: None,
        }
    }
}

pub(crate) fn attachment_name(target: &str) -> Option<String> {
    Url::parse(target)
        .ok()?
        .query_pairs()
        .find(|(key, value)| key == "name" && !value.is_empty())
        .map(|(_, value)| value.into_owned())
}

pub(crate) fn attachment_id(target: &str) -> Option<String> {
    let raw = target.strip_prefix(ATTACHMENTS)?.split(['?', '#']).next()?;
    let id = percent_decode_str(raw).decode_utf8().ok()?;
    valid_id(&id).then(|| id.into_owned())
}

pub(crate) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..") && !id.contains(['/', '\\']) && !id.chars().any(char::is_control)
}

pub(crate) enum Link {
    File(String),
    External(String),
    Attachment(String),
}

pub(crate) fn link(target: &str) -> Option<Link> {
    let target = target.trim();
    if target.starts_with(ATTACHMENTS) {
        return attachment_id(target).map(Link::Attachment);
    }
    if target.is_empty()
        || target.starts_with(['#', '?'])
        || target.starts_with("//")
        || target.contains('\0')
    {
        return None;
    }
    let windows = target.as_bytes().get(1) == Some(&b':')
        && target
            .as_bytes()
            .get(2)
            .is_some_and(|b| matches!(b, b'/' | b'\\'));
    if !windows && let Ok(url) = Url::parse(target) {
        return match url.scheme() {
            "https" | "http" | "mailto" => Some(Link::External(url.into())),
            "file" => url
                .to_file_path()
                .ok()
                .map(|p| Link::File(p.to_string_lossy().into_owned())),
            _ => None,
        };
    }
    let path = target.split('#').next()?;
    let decoded = percent_decode_str(path).decode_utf8().ok()?;
    if decoded.starts_with("//") || decoded.starts_with(r"\\") || decoded.contains('\0') {
        return None;
    }
    Some(Link::File(decoded.into_owned()))
}

impl TranscriptPane {
    pub(crate) fn open_link(&mut self, target: &str, window: &mut Window, cx: &mut Context<Self>) {
        match link(target) {
            Some(Link::File(path)) => cx.emit(TranscriptEvent::OpenFile(path)),
            Some(Link::External(url)) => cx.open_url(&url),
            Some(Link::Attachment(id)) => {
                let file = self
                    .history
                    .turns
                    .iter()
                    .rev()
                    .flat_map(|t| &t.item.attachments)
                    .find(|file| file.file_id == id)
                    .map(File::attachment)
                    .unwrap_or_else(|| {
                        File::named(
                            id,
                            attachment_name(target).unwrap_or_else(|| "attachment".into()),
                        )
                    });
                self.open_attachment(file, window, cx);
            }
            None => {}
        }
    }

    fn open_attachment(&mut self, file: File, window: &mut Window, cx: &mut Context<Self>) {
        if file.previewable() {
            self.show_viewer(file, window, cx);
        } else {
            self.save_file(file, cx);
        }
    }

    pub(crate) fn copy_image(&self, source: Source, cx: &mut Context<Self>) {
        let client = self.client.clone();
        desktop_ui::run(
            cx,
            async move { source.image(&client, false).await },
            |pane, result, cx| match result {
                Ok(image) => cx.write_to_clipboard(ClipboardItem::new_image(&image)),
                Err(error) => pane.media.error = Some(error.to_string()),
            },
        )
        .detach();
    }

    pub(crate) fn save_file(&self, file: File, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let name = file
            .name
            .rsplit(['/', '\\'])
            .next()
            .filter(|s| valid_id(s))
            .unwrap_or("attachment");
        let original = self
            .media
            .viewer
            .as_ref()
            .and_then(|viewer| viewer.original(&file.source));
        let picker = cx.prompt_for_new_path(std::path::Path::new(""), Some(name));
        desktop_ui::run(
            cx,
            async move {
                let Some(path) = picker.await?? else {
                    return Ok(());
                };
                if let Some(original) = original {
                    tokio::fs::write(path, &original.bytes).await?;
                    return Ok(());
                }
                let id = match file.source {
                    Source::File(id) => id,
                    Source::Inline(uri) => {
                        tokio::fs::write(path, inline_image(&uri)?.bytes).await?;
                        return Ok(());
                    }
                };
                let mut response = Source::response(&client, &id, false).await?;
                let mut file = tokio::fs::File::create(&path).await?;
                use tokio::io::AsyncWriteExt;
                while let Some(chunk) = response.chunk().await? {
                    file.write_all(&chunk).await?;
                }
                file.flush().await?;
                Ok(())
            },
            |pane, result, _| pane.media.error = result.err().map(|e| e.to_string()),
        )
        .detach();
    }

    pub(crate) fn attachments(
        &self,
        row_id: &str,
        files: &[Attachment],
        user: bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let mut stack = column()
            .min_w_0()
            .max_w_full()
            .gap(px(6.))
            .when(user, |d| d.items_end());
        for (index, file) in files.iter().enumerate() {
            stack = stack.child(self.attachment(row_id, File::attachment(file), index, user, cx));
        }
        stack
    }

    pub(crate) fn attachment(
        &self,
        row_id: &str,
        file: File,
        index: usize,
        user: bool,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let radius = px(if user { 16. } else { 8. });
        let tooltip = file.name.clone();
        let mut tile = div()
            .id(("attachment", index))
            .tooltip(move |window, cx| {
                gpui_component::tooltip::Tooltip::new(tooltip.clone()).build(window, cx)
            })
            .relative()
            .max_w_full()
            .min_w_0()
            .rounded(radius)
            .overflow_hidden()
            .cursor_pointer();
        if let Some(visual) = file.visual {
            let result = self
                .media
                .thumbnails
                .update(cx, |cache, cx| cache.get(file.source.clone(), row_id, cx));
            let (width, height) = preview_size(
                visual,
                result.as_ref().and_then(|r| r.as_ref().ok()).map(|image| {
                    let size = image.size(0);
                    size.width.0 as f32 / size.height.0 as f32
                }),
            );
            tile = tile
                .w(px(width))
                .aspect_ratio(width / height)
                .flex()
                .items_center()
                .justify_center()
                .when(visual != Visual::Image, |d| {
                    d.bg(cx.theme().muted)
                        .border_1()
                        .border_color(cx.theme().border)
                });
            tile = match result {
                Some(Ok(data)) => tile.child(img(data).id("image").size_full().rounded(radius)),
                Some(Err(_)) => tile.child(div().truncate().child(file.name.clone())),
                None => tile.child(Spinner::new().small()),
            };
            if visual != Visual::Image {
                let label = if visual == Visual::Pdf { "PDF" } else { "▶" };
                tile = tile.child(
                    div()
                        .absolute()
                        .bottom(px(6.))
                        .left(px(6.))
                        .rounded(px(4.))
                        .px(px(5.))
                        .bg(cx.theme().background.opacity(0.9))
                        .child(label),
                );
            }
        } else {
            tile = tile
                .bg(cx.theme().muted)
                .px(px(if user { 12. } else { 10. }))
                .py(px(7.))
                .when(!user, |d| {
                    d.h(px(56.)).border_1().border_color(cx.theme().border)
                })
                .flex()
                .items_center()
                .child(
                    row()
                        .min_w_0()
                        .max_w(px(if user { 236. } else { 180. }))
                        .gap(px(6.))
                        .child(icon(IconName::File, 16.))
                        .child(div().min_w_0().truncate().child(file.name.clone())),
                );
        }
        let weak = cx.weak_entity();
        let open = file.clone();
        tile.on_click(
            cx.listener(move |pane, _, window, cx| pane.open_attachment(open.clone(), window, cx)),
        )
        .context_menu(move |mut menu, _, _| {
            if file.visual == Some(Visual::Image) {
                let weak = weak.clone();
                let source = file.source.clone();
                menu = menu.item(PopupMenuItem::new("Copy Image").on_click(move |_, _, cx| {
                    let _ = weak.update(cx, |pane, cx| pane.copy_image(source.clone(), cx));
                }));
            }
            let weak = weak.clone();
            let file = file.clone();
            menu.item(PopupMenuItem::new("Save As…").on_click(move |_, _, cx| {
                let _ = weak.update(cx, |pane, cx| pane.save_file(file.clone(), cx));
            }))
        })
    }
}

pub(crate) fn pending(name: &str, cx: &gpui::App) -> gpui::AnyElement {
    row()
        .max_w_full()
        .w(px(320.))
        .aspect_ratio(16. / 9.)
        .gap(px(6.))
        .rounded(px(8.))
        .bg(cx.theme().muted)
        .justify_center()
        .child(Spinner::new().small())
        .child(div().min_w_0().truncate().child(name.to_owned()))
        .into_any_element()
}

fn preview_size(visual: Visual, ratio: Option<f32>) -> (f32, f32) {
    let fallback = if visual == Visual::Pdf {
        8.5 / 11.
    } else {
        16. / 9.
    };
    let ratio = ratio
        .filter(|r| r.is_finite() && *r > 0.)
        .unwrap_or(fallback);
    ((280. * ratio).min(320.), (320. / ratio).min(280.))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attachment::visual;
    #[test]
    fn visual_files_use_bounded_swift_geometry_and_named_links_keep_their_type() {
        let target = "https://attachments.codevisor.invalid/shot?name=screen%20recording.MP4";
        let file = File::named(
            attachment_id(target).unwrap(),
            attachment_name(target).unwrap(),
        );
        assert_eq!(file.name, "screen recording.MP4");
        assert_eq!(file.visual, Some(Visual::Video));
        assert_eq!(preview_size(Visual::Image, None), (320., 180.));
        assert_eq!(preview_size(Visual::Image, Some(0.5)), (140., 280.));
        assert_eq!(preview_size(Visual::Image, Some(2.)), (320., 160.));
        assert_eq!(
            preview_size(Visual::Pdf, Some(f32::NAN)),
            (280. * (8.5 / 11.), 280.)
        );
        assert_eq!(
            visual("paper.PDF", "application/octet-stream"),
            Some(Visual::Pdf)
        );
        assert_eq!(visual("notes.txt", "text/plain"), None);
    }

    #[test]
    fn routing_keeps_local_files_attachments_and_web_links_distinct() {
        assert!(
            matches!(link("https://attachments.codevisor.invalid/a%20b?name=hi"),Some(Link::Attachment(id)) if id=="a b")
        );
        assert!(
            matches!(link("https://example.com/file"),Some(Link::External(url)) if url=="https://example.com/file")
        );
        assert!(
            matches!(link("src/a%20file.rs#L21"),Some(Link::File(path)) if path=="src/a file.rs")
        );
        assert!(
            matches!(link(r"C:\repo\file.rs"),Some(Link::File(path)) if path==r"C:\repo\file.rs")
        );
        for invalid in [
            "javascript:alert(1)",
            "%2F%2Fremote",
            "%5C%5Cserver%5Cfile",
            "file%00name",
            "data:text/html,test",
            "#anchor",
            "//other",
            "https://attachments.codevisor.invalid/%2e%2e",
            "https://attachments.codevisor.invalid/a%2Fb",
        ] {
            assert!(link(invalid).is_none(), "{invalid}");
        }
    }
}
