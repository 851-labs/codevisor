use gpui::{App, BoxShadow, Div, Hsla, Styled, black, px, white};
use gpui_component::ActiveTheme;

pub fn control(cx: &App) -> Div {
    crate::row()
        .min_w_0()
        .text_color(label(cx))
        .text_size(px(12.))
        .pt(px(2.))
}

pub fn label(cx: &App) -> Hsla {
    if cx.theme().is_dark() {
        white()
    } else {
        black()
    }
}

pub fn secondary(cx: &App) -> Hsla {
    if cx.theme().is_dark() {
        white().opacity(0.55)
    } else {
        black().opacity(0.41)
    }
}

pub fn elevated(panel: Div, cx: &App) -> Div {
    let dark = cx.theme().is_dark();
    let rim = label(cx).opacity(if dark { 0.15 } else { 0.08 });
    let edge = label(cx).opacity(if dark { 0.08 } else { 0.16 });
    let shade = black().opacity(if dark { 0.18 } else { 0.04 });
    panel.shadow(vec![
        BoxShadow::new(px(0.), px(6.), shade).blur_radius(px(7.)),
        BoxShadow::new(px(0.), px(0.), rim).spread_radius(px(1.)),
        BoxShadow::new(px(-1.), px(0.), edge),
        BoxShadow::new(px(1.), px(0.), edge),
    ])
}
