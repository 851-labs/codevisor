use super::Ui;
use desktop_ui::column;
use gpui::{Div, FontWeight, Role, SharedString, div, prelude::*, px};
use gpui_component::ActiveTheme;

const INSET: f32 = 10.;
const RULE: f32 = 1.;
const SECTION_GAP: f32 = 30.;

pub(super) fn form(ui: &Ui) -> Div {
    ui.stack()
        .gap(px(SECTION_GAP))
        .text_size(px(13.))
        .line_height(px(16.))
}

pub(super) fn section(
    ui: &Ui,
    title: &'static str,
    rows: Vec<Div>,
    footer: impl Into<SharedString>,
) -> Div {
    let footer = footer.into();
    column()
        .w_full()
        .flex_none()
        .gap(px(INSET))
        .child(
            div()
                .id(format!("general-heading-{title}"))
                .role(Role::Heading)
                .aria_label(title)
                .mx(px(INSET))
                .font_weight(FontWeight::SEMIBOLD)
                .child(title),
        )
        .child(card(ui, rows))
        .when(!footer.is_empty(), |section| {
            section.child(
                ui.note(footer.clone())
                    .id(format!("general-footer-{title}"))
                    .role(Role::Label)
                    .aria_label(footer)
                    .mx(px(INSET))
                    .line_height(px(14.)),
            )
        })
}

fn card(ui: &Ui, rows: Vec<Div>) -> Div {
    let theme = ui.cx.theme();
    let mut card = column()
        .w_full()
        .flex_none()
        .rounded(px(10.))
        .bg(theme.group_box)
        .border(px(RULE))
        .border_color(theme.border)
        .p(px(INSET - RULE))
        .gap(px(INSET));

    for (index, row) in rows.into_iter().enumerate() {
        if index > 0 {
            card = card.child(div().flex_none().h(px(RULE)).bg(theme.border));
        }
        card = card.child(row.w_full().flex_none());
    }
    card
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
