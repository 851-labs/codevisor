use crate::{column, keyboard_button, material, row};
use gpui::{
    App, BoxShadow, Div, ElementId, Entity, Focusable, FontWeight, Role, Stateful, Window, div,
    prelude::*, px, rgb,
};
use gpui_component::{
    ActiveTheme,
    input::{Input, InputState},
};

pub const WIDTH: f32 = 260.;
pub const INPUT_HEIGHT: f32 = 136.;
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

pub fn surface<T: Styled>(panel: T, cx: &App) -> T {
    let dark = cx.theme().is_dark();
    panel
        .rounded(px(RADIUS))
        .bg(rgb(if dark { 0x333333 } else { 0xf7f7f7 }))
        .shadow(vec![
            BoxShadow::new(px(0.), px(12.), gpui::black().opacity(0.18)).blur_radius(px(25.)),
            BoxShadow::new(px(0.), px(0.), material::label(cx).opacity(0.12)).spread_radius(px(1.)),
        ])
}

pub fn title(label: &'static str) -> Stateful<Div> {
    div()
        .id("alert-title")
        .role(Role::Heading)
        .aria_label(label)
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

pub fn input(
    title_text: &'static str,
    label: &'static str,
    input: &Entity<InputState>,
    window: &Window,
    cx: &App,
) -> Div {
    let focused = input.focus_handle(cx).is_focused(window);
    column()
        .size_full()
        .px(px(INSET))
        .pt(px(19.))
        .pb(px(INSET))
        .gap(px(12.))
        .child(title(title_text))
        .child(
            row()
                .h(px(HEIGHT))
                .px(px(11.))
                .flex_none()
                .rounded(px(9.))
                .bg(cx.theme().background)
                .border_2()
                .border_color(if focused {
                    cx.theme().primary
                } else {
                    cx.theme().border
                })
                .child(
                    Input::new(input)
                        .aria_label(label)
                        .appearance(false)
                        .min_h(px(24.))
                        .max_h(px(24.))
                        .p_0()
                        .text_size(px(13.)),
                ),
        )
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
        material::label(cx).opacity(if cx.theme().is_dark() { 0.14 } else { 0.08 })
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
    let hover = bg.blend(material::label(cx).opacity(0.065));
    keyboard_button(control, cx)
        .cursor_pointer()
        .hover(move |button| button.bg(hover))
}
