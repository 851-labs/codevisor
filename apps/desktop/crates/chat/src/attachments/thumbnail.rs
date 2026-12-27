mod tile;
use super::{
    Chip, Transfer,
    poster::{Poster, Visual},
};
use crate::{ChatPane, controls};
use desktop_ui::{column, icon, row};
use gpui::RenderImage;
use gpui::{
    App, Context, Div, Entity, EntityId, FontWeight, ObjectFit, Role, Stateful, black, div, img,
    prelude::*, px, white,
};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use std::sync::Arc;
pub use tile::attachment_tile;

pub fn attachment_strip(scroll: &gpui::ScrollHandle) -> Stateful<Div> {
    row()
        .id("attachments")
        .w_full()
        .gap(px(10.))
        .overflow_x_scroll()
        .track_scroll(scroll)
}

impl ChatPane {
    pub(crate) fn thumbnails(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let runner = self.api.client.is_runner();
        attachment_strip(&self.attachment_scroll).children(
            self.files
                .iter()
                .enumerate()
                .map(|(index, file)| thumbnail(index, file, runner, &self.attachment_scroll, cx)),
        )
    }
}

fn thumbnail(
    index: usize,
    file: &Entity<Chip>,
    runner: bool,
    scroll: &gpui::ScrollHandle,
    cx: &Context<ChatPane>,
) -> impl IntoElement + use<> {
    let chip = file.read(cx);
    let id = file.entity_id();
    let face = if runner {
        document_face(&chip.name, false, cx).id(("unavailable-file", index))
    } else {
        activate(index, id, chip, cx)
    };
    let remove = remove_attachment_button(index, &chip.name, cx).on_click(cx.listener(
        move |this, _, window, cx| {
            cx.stop_propagation();
            if this.can_compose(cx)
                && !this.saving()
                && !this.transcript.read(cx).attachment_preview_open()
                && this
                    .files
                    .get(index)
                    .is_some_and(|file| file.entity_id() == id)
            {
                this.files.remove(index);
                this.attachments_changed(cx);
                this.focus_editor(window, cx);
            }
        },
    ));
    attachment_tile(("file", id).into(), index, scroll, face, Some(remove))
}

fn activate(index: usize, id: EntityId, chip: &Chip, cx: &Context<ChatPane>) -> Stateful<Div> {
    if let Transfer::Failed(reason) = &chip.state {
        let action = if chip.needs_file() {
            "Reattach"
        } else {
            "Retry"
        };
        let name = chip.display_name();
        let label = format!("{action} {name}");
        let help = format!("{label}\n{reason}");
        let focus = cx.theme().primary;
        return retry_face(action, name, chip.visual().is_some(), cx)
            .id(("retry-file", index))
            .cursor_pointer()
            .role(Role::Button)
            .aria_label(label)
            .aria_description(reason.clone())
            .tab_index(0)
            .focus(move |s| s.border_color(focus))
            .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx))
            .on_click(cx.listener(move |this, _, window, cx| {
                cx.stop_propagation();
                if !this.transcript.read(cx).attachment_preview_open() {
                    this.retry_file(id, window, cx);
                }
            }));
    }

    let kind = chip.visual();
    let image = chip.image();
    let name = chip.name.clone();
    face(
        &name,
        kind,
        image,
        matches!(chip.state, Transfer::Uploading),
        cx,
    )
    .cursor_pointer()
    .id(("preview-file", index))
    .role(Role::Button)
    .aria_label(format!("Attachment {name}"))
    .tab_index(0)
    .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
    .tooltip(move |window, cx| Tooltip::new(name.clone()).build(window, cx))
    .on_click(cx.listener(move |this, _, window, cx| {
        cx.stop_propagation();
        if !this.transcript.read(cx).attachment_preview_open() {
            this.open_composer_attachment(id, window, cx);
        }
    }))
}

impl Chip {
    pub(super) fn image(&self) -> Option<&Arc<RenderImage>> {
        match &self.thumbnail {
            Poster::Ready(loaded, image) if Some(*loaded) == self.visual() => Some(image),
            _ => None,
        }
    }
}

pub fn staged_attachment_face(name: &str, image: Option<&Arc<RenderImage>>, cx: &App) -> Div {
    let kind = Visual::from_name(name).or_else(|| image.map(|_| Visual::Image));
    face(name, kind, image, false, cx)
}

pub fn preparing_attachment_face(name: &str, cx: &App) -> Div {
    face(name, Visual::from_name(name), None, true, cx)
}

fn face(
    name: &str,
    kind: Option<Visual>,
    image: Option<&Arc<RenderImage>>,
    loading: bool,
    cx: &App,
) -> Div {
    match kind {
        Some(_) if loading && image.is_none() => frame(
            row()
                .size(px(96.))
                .rounded(px(12.))
                .justify_center()
                .child(controls::spinner()),
            cx,
        ),
        Some(kind) => frame(visual(kind, image, cx), cx).when(loading, |face| {
            face.child(overlay(0.25).child(controls::spinner()))
        }),
        None => document_face(name, loading, cx),
    }
}

fn frame(content: Div, cx: &App) -> Div {
    content
        .relative()
        .overflow_hidden()
        .border_1()
        .border_color(cx.theme().border)
        .bg(cx.theme().muted)
}

fn document_face(name: &str, loading: bool, cx: &App) -> Div {
    let content = row()
        .h(px(56.))
        .max_w(px(200.))
        .px(px(10.))
        .gap(px(6.))
        .rounded(px(8.))
        .text_size(px(12.))
        .when(loading, |tile| {
            tile.child(controls::spinner().size(px(18.)))
        })
        .when(!loading, |tile| {
            tile.child(icon(IconName::File, 18.).text_color(cx.theme().muted_foreground))
        })
        .child(
            div()
                .min_w_0()
                .truncate()
                .text_ellipsis_middle()
                .child(name.to_owned()),
        );
    frame(content, cx)
}

fn visual(kind: Visual, image: Option<&Arc<RenderImage>>, cx: &App) -> Div {
    let face = row().size(px(96.)).rounded(px(12.)).justify_center();
    let face = if let Some(image) = image {
        face.child(img(image.clone()).size_full().object_fit(ObjectFit::Cover))
    } else {
        let symbol = match kind {
            Visual::Video => IconName::Video,
            Visual::Pdf => IconName::FileText,
            Visual::Image => IconName::Image,
            Visual::Model => IconName::Box,
        };
        face.child(icon(symbol, 20.).text_color(cx.theme().muted_foreground))
    };
    match kind {
        Visual::Pdf => face.child(pdf_badge()),
        Visual::Video => face.child(play_badge()),
        Visual::Image | Visual::Model => face,
    }
}

fn pdf_badge() -> Div {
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
        .child("PDF")
}

fn play_badge() -> Div {
    row()
        .absolute()
        .size(px(24.))
        .rounded_full()
        .justify_center()
        .bg(black().opacity(0.6))
        .border_1()
        .border_color(white().opacity(0.3))
        .text_color(white())
        .child(icon(IconName::Play, 11.))
}

fn overlay(opacity: f32) -> Div {
    column()
        .absolute()
        .inset_0()
        .items_center()
        .justify_center()
        .bg(black().opacity(opacity))
        .text_color(white())
}

fn retry_face(action: &'static str, name: &str, visual: bool, cx: &App) -> Div {
    let content = if visual {
        column()
            .size(px(96.))
            .rounded(px(12.))
            .items_center()
            .px(px(6.))
            .pt(px(12.))
    } else {
        column()
            .h(px(56.))
            .min_w(px(118.))
            .max_w(px(200.))
            .rounded(px(8.))
            .pl(px(10.))
            .pr(px(26.))
    };
    let heading = row()
        .gap(px(4.))
        .text_size(px(12.))
        .line_height(px(16.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(cx.theme().foreground)
        .child(icon(IconName::TriangleAlert, 14.).text_color(cx.theme().warning))
        .child(action);
    let filename = div()
        .max_w_full()
        .truncate()
        .text_ellipsis_middle()
        .text_size(px(11.))
        .line_height(px(14.))
        .text_color(cx.theme().muted_foreground)
        .child(name.to_owned());
    frame(
        content
            .justify_center()
            .gap(px(2.))
            .child(heading)
            .child(filename),
        cx,
    )
}

pub fn remove_attachment_button(index: usize, name: &str, cx: &App) -> Stateful<Div> {
    row()
        .id(("remove-file", index))
        .role(Role::Button)
        .aria_label(format!("Remove {name}"))
        .tab_index(0)
        .focus_visible(|s| s.opacity(1.).border_2().border_color(cx.theme().ring))
        .absolute()
        .top(px(4.))
        .right(px(4.))
        .size(px(18.))
        .rounded_full()
        .justify_center()
        .bg(black().opacity(0.78))
        .border_1()
        .border_color(white().opacity(0.85))
        .text_color(white())
        .cursor_pointer()
        .opacity(0.)
        .group_hover("attachment-tile", |style| style.opacity(1.))
        .tooltip(|window, cx| Tooltip::new("Remove attachment").build(window, cx))
        .occlude()
        .child(icon(IconName::X, 11.))
}
