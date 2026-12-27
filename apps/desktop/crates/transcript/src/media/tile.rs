use super::File;
use crate::{
    TranscriptPane, api::Attachment, attachment::Preview, excerpt::Excerpt, markdown, patch::Patch,
    pictures::Source,
};
use desktop_media::preview::Kind;
use desktop_ui::{Spinner, column, icon, muted, row};
use gpui::{Context, Div, FontWeight, ObjectFit, Stateful, black, div, img, prelude::*, px, white};
use gpui_component::{ActiveTheme, Sizable};
use gpui_kit_assets::IconName;

pub(crate) enum Placement<'a> {
    User,
    Answer(Option<&'a str>),
    Tool,
}

impl TranscriptPane {
    pub(crate) fn user_attachments(
        &self,
        row_id: &str,
        files: &[Attachment],
        cx: &mut Context<Self>,
    ) -> Div {
        column()
            .min_w_0()
            .max_w_full()
            .items_end()
            .gap(px(8.))
            .children(files.iter().enumerate().map(|(index, file)| {
                self.attachment(row_id, File::attachment(file), index, Placement::User, cx)
            }))
    }

    pub(crate) fn attachment(
        &self,
        row_id: &str,
        file: File,
        index: usize,
        placement: Placement,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let user = matches!(placement, Placement::User);
        let radius = px(if user { 16. } else { 8. });
        let label = match placement {
            Placement::Answer(Some(label)) => label,
            _ => &file.name,
        };
        let tooltip = file.name.clone();
        let tile = div()
            .id(("attachment", index))
            .tooltip(move |window, cx| {
                gpui_component::tooltip::Tooltip::new(tooltip.clone()).build(window, cx)
            })
            .role(gpui::Role::Button)
            .aria_label(format!("Attachment {label}"))
            .relative()
            .max_w_full()
            .min_w_0()
            .rounded(radius)
            .overflow_hidden()
            .cursor_pointer();
        let tile = if let Some(kind) = file.visual() {
            self.thumbnail(tile, &file, kind, row_id, user, cx)
        } else if let Some(excerpt) = self.file_excerpt(&file, row_id, index, cx) {
            return self
                .attachment_actions(tile.w_full().child(excerpt), row_id, file, cx)
                .into_any_element();
        } else {
            chip(tile, &file.name, user, cx)
        };
        let caption = matches!(placement, Placement::Answer(_)) && !file.is_image();
        let label = caption.then(|| muted(label.to_owned(), cx).text_size(px(11.)));
        let tile = self.attachment_actions(tile, row_id, file, cx);
        if let Some(label) = label {
            column()
                .items_start()
                .min_w_0()
                .max_w_full()
                .gap(px(4.))
                .child(tile)
                .child(label)
                .into_any_element()
        } else {
            tile.into_any_element()
        }
    }

    fn thumbnail(
        &self,
        tile: Stateful<Div>,
        file: &File,
        kind: Kind,
        row_id: &str,
        user: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let result = self
            .media
            .thumbnails
            .update(cx, |cache, cx| cache.get(file.thumbnail_key(), row_id, cx));
        thumbnail(tile, kind, result, user, cx)
    }

    fn file_excerpt(
        &self,
        file: &File,
        row_id: &str,
        index: usize,
        cx: &mut Context<Self>,
    ) -> Option<Div> {
        let Source::File(id) = &file.source else {
            return None;
        };
        if file.preview != Preview::Text {
            return None;
        }
        let result = self.media.excerpts.update(cx, |cache, cx| {
            cache.get((id.clone(), file.name.clone()), row_id, cx)
        });
        let header = row()
            .w_full()
            .gap(px(6.))
            .px(px(10.))
            .py(px(8.))
            .text_size(px(12.))
            .child(desktop_icons::file(&file.name, 14., cx))
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .truncate()
                    .text_ellipsis_middle()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(file.name.clone()),
            );
        let frame = column().w_full().min_w_0().bg(cx.theme().muted);
        let id = format!("file:{row_id}:{index}:{id}");
        let (content, truncated) = match result {
            Some(Err(_) | Ok(Excerpt::Binary)) => return None,
            None => return Some(frame.child(header.child(Spinner::new().small()))),
            Some(Ok(Excerpt::Missing)) => return Some(frame.child(header.child("File Not Found"))),
            Some(Ok(Excerpt::Empty)) => return Some(frame.child(header.child("Empty file"))),
            Some(Ok(Excerpt::Code { source, truncated })) => (
                markdown::code_block(source, id, 320.).into_any_element(),
                truncated,
            ),
            Some(Ok(Excerpt::Patch {
                files,
                lines,
                truncated,
            })) => (
                Patch::attachment(id, files, lines).into_any_element(),
                truncated,
            ),
        };
        let header = header
            .child(icon(IconName::ExternalLink, 12.))
            .child("Open");
        let code = div()
            .id("excerpt")
            .cursor_text()
            .w_full()
            .min_w_0()
            .on_click(|_, _, cx| cx.stop_propagation())
            .child(content);
        Some(frame.child(header).child(code).when(truncated, |frame| {
            frame.child(
                div()
                    .px(px(10.))
                    .py(px(4.))
                    .text_size(px(12.))
                    .text_color(cx.theme().link)
                    .child("Open to see more"),
            )
        }))
    }
}

pub fn message_attachment(
    id: gpui::ElementId,
    name: &str,
    image: Option<&std::sync::Arc<gpui::RenderImage>>,
    cx: &gpui::App,
) -> Stateful<Div> {
    let tile = div()
        .id(id)
        .relative()
        .min_w_0()
        .max_w_full()
        .flex_none()
        .rounded(px(16.))
        .overflow_hidden();
    match image {
        Some(image) => {
            let kind = Kind::media(name).unwrap_or(Kind::Image);
            thumbnail(tile, kind, Some(Ok(image.clone())), true, cx)
        }
        None => chip(tile, name, true, cx),
    }
}

fn thumbnail(
    tile: Stateful<Div>,
    kind: Kind,
    result: Option<Result<std::sync::Arc<gpui::RenderImage>, gpui::ImageCacheError>>,
    user: bool,
    cx: &gpui::App,
) -> Stateful<Div> {
    let ratio = result.as_ref().and_then(|r| r.as_ref().ok()).map(|image| {
        let size = image.size(0);
        size.width.0 as f32 / size.height.0 as f32
    });
    let (width, height) = preview_size(kind, ratio);
    let tile = tile
        .w(px(width))
        .aspect_ratio(width / height)
        .flex()
        .items_center()
        .justify_center()
        .when(kind != Kind::Image, |tile| tile.bg(cx.theme().muted))
        .when(kind != Kind::Image && !user, |tile| {
            tile.border_1().border_color(cx.theme().border)
        });
    let tile = match result {
        Some(Ok(data)) => tile.child(
            img(data)
                .id("image")
                .size_full()
                .rounded(px(if user { 16. } else { 8. }))
                .object_fit(ObjectFit::Contain),
        ),
        Some(Err(_)) => tile.child(
            icon(
                match kind {
                    Kind::Video => IconName::Video,
                    Kind::Pdf => IconName::FileText,
                    Kind::Model => IconName::Box,
                    _ => IconName::Image,
                },
                20.,
            )
            .text_color(cx.theme().muted_foreground),
        ),
        None => tile.child(Spinner::new().small()),
    };
    tile.children(badge(kind))
}

fn chip(tile: Stateful<Div>, name: &str, user: bool, cx: &gpui::App) -> Stateful<Div> {
    let symbol = if Kind::media(name) == Some(Kind::Model) {
        IconName::Box
    } else {
        IconName::File
    };
    tile.bg(cx.theme().muted)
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
                .child(icon(symbol, 18.).text_color(cx.theme().muted_foreground))
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_ellipsis_middle()
                        .child(name.to_owned()),
                ),
        )
}

fn badge(kind: Kind) -> Option<Div> {
    match kind {
        Kind::Pdf => Some(
            div()
                .absolute()
                .bottom(px(4.))
                .left(px(4.))
                .rounded(px(4.))
                .px(px(4.))
                .py(px(2.))
                .bg(black().opacity(0.55))
                .text_color(white())
                .text_size(px(10.))
                .line_height(px(12.))
                .font_weight(FontWeight::BOLD)
                .child("PDF"),
        ),
        Kind::Video => Some(
            row()
                .absolute()
                .size(px(24.))
                .rounded_full()
                .justify_center()
                .bg(black().opacity(0.6))
                .border_1()
                .border_color(white().opacity(0.3))
                .text_color(white())
                .child(icon(IconName::Play, 11.)),
        ),
        _ => None,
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
        .child(
            div()
                .min_w_0()
                .truncate()
                .text_ellipsis_middle()
                .child(name.to_owned()),
        )
        .into_any_element()
}

fn preview_size(visual: Kind, ratio: Option<f32>) -> (f32, f32) {
    let fallback = match visual {
        Kind::Pdf => 8.5 / 11.,
        Kind::Model => 4. / 3.,
        _ => 16. / 9.,
    };
    let ratio = ratio
        .filter(|r| r.is_finite() && *r > 0.)
        .unwrap_or(fallback);
    ((280. * ratio).min(320.), (320. / ratio).min(280.))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::{attachment_id, attachment_name};

    #[test]
    fn model_tiles_use_the_swift_aspect_ratio_only_for_bounded_uploads() {
        assert_eq!(preview_size(Kind::Model, None), (320., 240.));
        let mut data = Attachment {
            name: "Scene".into(),
            file_id: "model".into(),
            kind: "file".into(),
            mime_type: "MODEL/GLTF-BINARY".into(),
            size_bytes: 24_412,
        };
        assert_eq!(File::attachment(&data).visual(), Some(Kind::Model));
        assert!(
            File::named(Source::File("alias".into()), "scene.glb".into())
                .visual()
                .is_none()
        );
        for size in [0, 4 * 1024 * 1024 + 1] {
            data.size_bytes = size;
            assert_eq!(File::attachment(&data).visual(), None);
        }
    }

    #[test]
    fn visual_files_use_bounded_swift_geometry_and_named_links_keep_their_type() {
        let target = "https://attachments.codevisor.invalid/shot?name=screen%20recording.MP4";
        let file = File::named(
            Source::File(attachment_id(target).unwrap()),
            attachment_name(target).unwrap(),
        );
        assert_eq!(file.name, "screen recording.MP4");
        assert_eq!(file.visual(), Some(Kind::Video));
        assert_eq!(preview_size(Kind::Image, None), (320., 180.));
        assert_eq!(preview_size(Kind::Image, Some(0.5)), (140., 280.));
        assert_eq!(preview_size(Kind::Image, Some(2.)), (320., 160.));
        assert_eq!(
            preview_size(Kind::Pdf, Some(f32::NAN)),
            (280. * (8.5 / 11.), 280.)
        );
        assert_eq!(
            File::named(Source::File("report".into()), "paper.PDF".into()).visual(),
            Some(Kind::Pdf)
        );
        assert_eq!(
            File::named(Source::File("notes".into()), "notes.txt".into()).visual(),
            None
        );
    }
}
