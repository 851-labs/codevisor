use super::Ui;
use crate::grouped::{GENERAL, INSET};
use desktop_ui::column;
use gpui::{Div, FontWeight, Role, SharedString, prelude::*, px};
use gpui_component::ActiveTheme;

pub(super) fn section(
    ui: &Ui,
    title: &'static str,
    rows: Vec<Div>,
    footer: impl Into<SharedString>,
) -> Div {
    let footer = footer.into();
    GENERAL
        .section(title, rows, ui.cx.theme())
        .when(!footer.is_empty(), |section| {
            section.child(
                ui.note(footer.clone())
                    .id(format!("general-footer-{title}"))
                    .role(Role::Label)
                    .aria_label(footer)
                    .mx(INSET)
                    .line_height(px(14.)),
            )
        })
}

pub(super) fn labels(ui: &Ui, title: &'static str, detail: &'static str) -> Div {
    column()
        .flex_1()
        .min_w_0()
        .gap(px(2.))
        .child(gpui::text!(id = format!("general-title-{title}"), title))
        .child(
            ui.note(detail)
                .id(format!("general-detail-{title}"))
                .role(Role::Label)
                .aria_label(detail)
                .font_weight(FontWeight::NORMAL)
                .line_height(px(15.)),
        )
}
