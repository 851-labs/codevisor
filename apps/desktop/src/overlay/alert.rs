use crate::controls::keyboard_button;
use desktop_ui::row;
use gpui::{App, BoxShadow, Div, ElementId, FontWeight, Role, Stateful, div, prelude::*, px, rgb};
use gpui_component::ActiveTheme;

pub const WIDTH: f32 = 260.;
pub const INSET: f32 = 15.;
pub const HEIGHT: f32 = 30.;
pub const GAP: f32 = 6.;
const RADIUS: f32 = 23.;

#[derive(Clone, Copy)]
pub enum Action {
    Cancel,
    Default,
    Disabled,
}

pub(super) fn surface(panel: Div, cx: &App) -> Div {
    let dark = cx.theme().is_dark();
    panel
        .rounded(px(RADIUS))
        .bg(rgb(if dark { 0x333333 } else { 0xf7f7f7 }))
        .shadow(vec![
            BoxShadow::new(px(0.), px(12.), gpui::black().opacity(0.18)).blur_radius(px(25.)),
            BoxShadow::new(
                px(0.),
                px(0.),
                desktop_ui::material::label(cx).opacity(0.12),
            )
            .spread_radius(px(1.)),
        ])
}

pub fn title(label: &'static str) -> Div {
    div()
        .mx(px(6.))
        .h(px(18.))
        .text_center()
        .line_height(px(18.))
        .text_size(px(13.))
        .font_weight(FontWeight::SEMIBOLD)
        .child(label)
}

pub fn actions() -> Div {
    row().gap(px(GAP)).h(px(HEIGHT)).flex_none()
}

pub fn button(
    id: impl Into<ElementId>,
    label: &'static str,
    action: Action,
    cx: &App,
) -> Stateful<Div> {
    let primary = matches!(action, Action::Default);
    let bg = if primary {
        cx.theme().primary
    } else {
        desktop_ui::material::label(cx).opacity(if cx.theme().is_dark() { 0.14 } else { 0.08 })
    };
    let control = row()
        .id(id)
        .role(Role::Button)
        .aria_label(label)
        .flex_1()
        .min_w_0()
        .justify_center()
        .h(px(HEIGHT))
        .rounded_full()
        .text_size(px(13.))
        .bg(bg)
        .when(primary, |button| button.text_color(gpui::white()))
        .child(label);
    if matches!(action, Action::Disabled) {
        return control.opacity(0.45).cursor_default();
    }
    let hover = bg.blend(desktop_ui::material::label(cx).opacity(0.065));
    keyboard_button(control, cx)
        .cursor_pointer()
        .hover(move |button| button.bg(hover))
}
