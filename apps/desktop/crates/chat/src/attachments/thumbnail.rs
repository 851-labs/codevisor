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
                .map(|(index, file)| thumbnail(index, file, runner, cx)),
        )
    }
}

fn thumbnail(
    index: usize,
    file: &Entity<Chip>,
    runner: bool,
    cx: &Context<ChatPane>,
) -> Stateful<Div> {
    let chip = file.read(cx);
    let id = file.entity_id();
    let kind = chip.visual().filter(|_| !runner);
    let image = match &chip.thumbnail {
        Poster::Ready(loaded, image) if Some(*loaded) == kind => Some(image),
        _ => None,
    };
    let face = face(&chip.name, kind, image, cx);
    div()
        .id(("file", index))
        .relative()
        .flex_none()
        .child(if runner {
            face.id(("unavailable-file", index))
        } else {
            activate(face.cursor_pointer(), index, id, chip, cx)
        })
        .child(
            remove_attachment_button(index, &chip.name).on_click(cx.listener(
                move |this, _, _, cx| {
                    cx.stop_propagation();
                    if this.can_compose(cx) && !this.saving() {
                        this.files.retain(|file| file.entity_id() != id);
                        this.attachments_changed(cx);
                    }
                },
            )),
        )
}

fn activate(
    face: Div,
    index: usize,
    id: EntityId,
    chip: &Chip,
    cx: &Context<ChatPane>,
) -> Stateful<Div> {
    if let Transfer::Failed(reason) = &chip.state {
        let help = format!("Upload failed: {reason}. Click to retry.");
        return face
            .id(("retry-file", index))
            .role(Role::Button)
            .aria_label(format!("Retry upload of {}", chip.name))
            .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx))
            .child(retry(cx))
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                if this.can_compose(cx)
                    && let Some(file) = this.files.iter().find(|file| file.entity_id() == id)
                    && file.read(cx).error().is_some()
                {
                    file.update(cx, |chip, cx| chip.start(this.api.client.clone(), cx));
                }
            }));
    }

    let name = chip.name.clone();
    face.id(("preview-file", index))
        .role(Role::Button)
        .aria_label(format!("Attachment {name}"))
        .tooltip(move |window, cx| Tooltip::new(name.clone()).build(window, cx))
        .when(matches!(chip.state, Transfer::Uploading), |face| {
            face.child(overlay(0.25).child(controls::spinner()))
        })
        .on_click(cx.listener(move |this, _, window, cx| {
            cx.stop_propagation();
            this.open_composer_attachment(id, window, cx);
        }))
}

pub fn staged_attachment_face(name: &str, image: Option<&Arc<RenderImage>>, cx: &App) -> Div {
    let kind = Visual::from_name(name).or_else(|| image.map(|_| Visual::Image));
    face(name, kind, image, cx)
}

fn face(name: &str, kind: Option<Visual>, image: Option<&Arc<RenderImage>>, cx: &App) -> Div {
    match kind {
        Some(kind) => visual(kind, image, cx),
        None => document(name, cx),
    }
    .relative()
    .overflow_hidden()
    .border_1()
    .border_color(cx.theme().border)
    .bg(cx.theme().muted)
}

fn document(name: &str, cx: &App) -> Div {
    row()
        .h(px(56.))
        .max_w(px(200.))
        .px(px(10.))
        .gap(px(6.))
        .rounded(px(8.))
        .text_size(px(12.))
        .child(icon(IconName::File, 18.).text_color(cx.theme().muted_foreground))
        .child(
            div()
                .min_w_0()
                .truncate()
                .text_ellipsis_middle()
                .child(name.to_owned()),
        )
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
        };
        face.child(icon(symbol, 20.).text_color(cx.theme().muted_foreground))
    };
    match kind {
        Visual::Pdf => face.child(pdf_badge()),
        Visual::Video => face.child(play_badge()),
        Visual::Image => face,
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

fn retry(cx: &App) -> Div {
    overlay(0.35)
        .gap(px(2.))
        .text_size(px(10.))
        .line_height(px(12.))
        .child(icon(IconName::TriangleAlert, 14.).text_color(cx.theme().warning))
        .child("Retry")
}

pub fn remove_attachment_button(index: usize, name: &str) -> Stateful<Div> {
    row()
        .id(("remove-file", index))
        .role(Role::Button)
        .aria_label(format!("Remove {name}"))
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
        .opacity(0.82)
        .hover(|style| style.opacity(1.))
        .tooltip(|window, cx| Tooltip::new("Remove attachment").build(window, cx))
        .occlude()
        .child(icon(IconName::X, 11.))
}
