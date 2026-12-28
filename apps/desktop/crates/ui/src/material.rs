mod panel;

pub use panel::sidebar_tint;

use gpui::{App, BoxShadow, Div, ElementId, Hsla, SharedString, black, prelude::*, px, rgb, white};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    popover::Popover,
};

pub fn panel_detail(cx: &App) -> Hsla {
    sidebar_tint(cx.theme().sidebar, cx.theme().is_dark(), false)
}

pub struct ListSelection {
    pub focused: Hsla,
    pub inactive: Hsla,
}

impl gpui::Global for ListSelection {}

#[cfg(debug_assertions)]
pub fn settle_scrollbars(cx: &mut App) {
    use std::time::Duration;
    let bar = &mut gpui_base::Theme::global_mut(cx).scrollbar;
    let motion = bar
        .motion()
        .with_idle(Duration::ZERO)
        .with_enter(Duration::ZERO)
        .with_exit(Duration::ZERO)
        .with_expand(Duration::ZERO);
    *bar = bar.clone().with_motion(motion);
}

pub fn list_selection(focused: bool, cx: &App) -> Hsla {
    if let Some(colors) = cx.try_global::<ListSelection>() {
        return if focused {
            colors.focused
        } else {
            colors.inactive
        };
    }
    if focused {
        cx.theme().primary
    } else {
        label(cx).opacity(if cx.theme().is_dark() { 0.11 } else { 0.07 })
    }
}

pub fn control(cx: &App) -> Div {
    crate::row()
        .min_w_0()
        .text_color(label(cx))
        .text_size(px(12.))
        .gap(px(6.))
}

#[derive(IntoElement)]
pub struct PickerLabel(pub Div);

impl RenderOnce for PickerLabel {
    fn render(self, window: &mut gpui::Window, _: &mut App) -> impl IntoElement {
        let low_density = window.scale_factor() <= 1.;
        self.0.when(low_density, |label| label.pt(px(2.)))
    }
}

pub fn location_label(title: SharedString, symbol: impl IntoElement, cx: &App) -> Div {
    control(cx)
        .child(
            crate::row()
                .w(px(14.))
                .flex_none()
                .justify_center()
                .child(symbol),
        )
        .child(PickerLabel(gpui::div().min_w_0().truncate().child(title)))
}

pub fn picker_button(id: impl Into<ElementId>, cx: &App) -> Button {
    let hover = cx.theme().foreground.opacity(0.06);
    Button::new(id)
        .custom(
            ButtonCustomVariant::new(cx)
                .hover(hover)
                .active(hover.opacity(0.)),
        )
        .small()
        .h(px(26.))
        .min_w_0()
        .max_w_full()
        .rounded(px(13.))
        .active(|button| button.opacity(0.8))
}

fn picker_surface(background: Hsla, dark: bool) -> Hsla {
    if dark {
        background.blend(gpui::rgba(0xdedfff20).into())
    } else {
        rgb(0xfefefe).into()
    }
}

pub fn picker_fill(cx: &App) -> Hsla {
    picker_surface(cx.theme().background, cx.theme().is_dark())
}

pub fn picker_popover(id: impl Into<ElementId>, cx: &App) -> Popover {
    let dark = cx.theme().is_dark();
    let surface = picker_fill(cx);
    let rim = label(cx).opacity(if dark { 0.035 } else { 0.04 });
    let shade = black().opacity(if dark { 0.05 } else { 0.055 });
    Popover::new(id)
        .arrow(true)
        .p_0()
        .rounded(px(18.))
        .bg(surface)
        .shadow(vec![
            BoxShadow::new(px(0.), px(6.), shade).blur_radius(px(12.)),
            BoxShadow::new(px(0.), px(0.), rim).spread_radius(px(0.5)),
        ])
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

pub fn secondary_text(cx: &App) -> Hsla {
    if cx.theme().is_dark() {
        cx.theme().muted_foreground
    } else {
        rgb(0x808080).into()
    }
}

pub fn message_bubble<T: Styled>(body: T, cx: &App) -> T {
    body.px(px(12.))
        .py(px(8.))
        .rounded(px(16.))
        .bg(cx.theme().foreground.opacity(0.08))
}

pub fn empty_state(
    title: impl Into<SharedString>,
    description: &'static str,
    glyph: crate::SystemIcon,
    cx: &App,
) -> Div {
    let secondary = if cx.theme().is_dark() {
        secondary(cx)
    } else {
        black().opacity(0.43)
    };
    crate::column()
        .flex_1()
        .min_h_0()
        .w_full()
        .items_center()
        .justify_center()
        .px(px(18.))
        .pb(px(17.))
        .text_center()
        .text_size(px(15.))
        .line_height(px(20.))
        .text_color(secondary)
        .child(glyph.color(secondary.opacity(0.75)))
        .child(
            gpui::div()
                .mt(px(22.))
                .mb(px(5.))
                .max_w_full()
                .truncate()
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .child(title.into()),
        )
        .child(gpui::div().w_full().max_w(px(320.)).child(description))
}

pub fn conversation_name(title: String, cx: &App) -> Div {
    let (fill, edge) = if cx.theme().is_dark() {
        (0x282934, 0x444551)
    } else {
        (0xfdfdfd, 0xe0e0e0)
    };
    crate::row()
        .h(px(26.))
        .min_w_0()
        .max_w_full()
        .rounded_full()
        .bg(rgb(fill))
        .border_1()
        .border_color(rgb(edge))
        .shadow(vec![
            BoxShadow::new(px(0.), px(6.), black().opacity(0.06)).blur_radius(px(12.)),
        ])
        .px(px(11.))
        .gap(px(3.))
        .text_color(label(cx))
        .text_size(px(13.))
        .line_height(px(16.))
        .font_weight(gpui::FontWeight::SEMIBOLD)
        .child(gpui::div().min_w_0().truncate().child(title))
}

pub fn toolbar_surface<T: Styled>(body: T, backdrop: Option<Hsla>, cx: &App) -> T {
    let dark = cx.theme().is_dark();
    let tint = if dark {
        white().opacity(0.09)
    } else {
        Hsla::from(gpui::rgb(0xf9f9f9)).opacity(0.55)
    };
    let shadow = black().opacity(if dark { 0.16 } else { 0.026 });
    body.bg(backdrop.map_or(tint, |color| color.blend(tint)))
        .shadow(vec![
            BoxShadow::new(px(0.), px(4.), shadow).blur_radius(px(8.)),
        ])
}

pub fn toolbar_plate(backdrop: Hsla, cx: &App) -> Div {
    let plate = gpui::div().absolute().inset_0().m(px(1.));
    if backdrop == cx.theme().sidebar {
        return panel::capsule(plate, backdrop, cx.theme().is_dark());
    }
    polished(plate, backdrop, Plate::Capsule, cx)
}

pub fn sliding_selection(body: Div, backdrop: Hsla, cx: &App) -> Div {
    panel::capsule(body, backdrop, cx.theme().is_dark())
}

pub(crate) fn sidebar_lift(body: Div, cx: &App) -> Div {
    polished(body.overflow_hidden(), cx.theme().sidebar, Plate::Lift, cx)
}

#[derive(Clone, Copy)]
enum Plate {
    Capsule,
    Lift,
}

impl Plate {
    fn shape(self, body: Div) -> Div {
        match self {
            Self::Capsule => body.rounded_full(),
            Self::Lift => body.rounded(px(8.5)),
        }
    }
}

fn polished(body: Div, backdrop: Hsla, plate: Plate, cx: &App) -> Div {
    let dark = cx.theme().is_dark();
    let tone = |gray| Hsla::from(rgb(gray)).opacity(0.6);
    let (center, lower, gloss, rim, edge) = if dark {
        let tint = Hsla::from(rgb(if backdrop == cx.theme().sidebar {
            0xc6cdff
        } else {
            0xc3c8e8
        }));
        match plate {
            Plate::Capsule => (tint.opacity(0.17), tint.opacity(0.175), 0.055, 0.18, 0.012),
            Plate::Lift => (tint.opacity(0.20), tint.opacity(0.23), 0.055, 0.20, 0.40),
        }
    } else {
        (tone(0xf3f3f3), tone(0xfcfcfc), 0.54, 0.91, 0.085)
    };
    let surface = gpui::linear_gradient(
        180.,
        gpui::linear_color_stop(backdrop.blend(center), 0.28),
        gpui::linear_color_stop(backdrop.blend(lower), 0.68),
    );
    let sheen = gpui::linear_gradient(
        180.,
        gpui::linear_color_stop(white().opacity(gloss), 0.),
        gpui::linear_color_stop(white().opacity(0.), if dark { 0.16 } else { 0.32 }),
    );
    let shadow = match plate {
        Plate::Capsule => BoxShadow::new(
            px(0.),
            px(4.),
            black().opacity(if dark { 0.026 } else { 0.02 }),
        )
        .blur_radius(px(8.)),
        Plate::Lift => BoxShadow::new(px(0.), px(2.), black().opacity(0.18)).blur_radius(px(6.)),
    };
    plate
        .shape(body)
        .bg(surface)
        .shadow(vec![
            shadow,
            BoxShadow::new(px(0.), px(0.), black().opacity(edge)).spread_radius(px(0.5)),
        ])
        .child(
            plate
                .shape(gpui::div().absolute().inset_0())
                .bg(sheen)
                .border_1()
                .border_color(white().opacity(rim)),
        )
}

pub fn toolbar_rim(cx: &App) -> Hsla {
    label(cx).opacity(if cx.theme().is_dark() { 0.14 } else { 0.19 })
}

pub fn elevated(panel: Div, cx: &App) -> Div {
    panel.shadow(elevation(cx))
}

pub fn composer_ink(cx: &App) -> Hsla {
    if cx.theme().is_dark() {
        rgb(0x888a9a).into()
    } else {
        secondary(cx)
    }
}

pub fn composer_fill(cx: &App) -> Hsla {
    let theme = cx.theme();
    if theme.is_dark() {
        theme.background.blend(gpui::rgba(0xdadfff26).into())
    } else {
        theme.background.blend(theme.foreground.opacity(0.004))
    }
}

pub fn location_surface(body: Div, cx: &App) -> Div {
    if cx.theme().is_dark() {
        return elevated(body, cx).bg(composer_fill(cx));
    }
    let tint = |alpha| {
        cx.theme()
            .background
            .blend(cx.theme().foreground.opacity(alpha))
    };
    elevated(body, cx).bg(gpui::linear_gradient(
        180.,
        gpui::linear_color_stop(tint(0.027), 0.3),
        gpui::linear_color_stop(tint(0.01), 0.78),
    ))
}

fn elevation(cx: &App) -> Vec<BoxShadow> {
    if !cx.theme().is_dark() {
        return surface_shadows(cx, 6., 0.045);
    }
    let edge = black().opacity(0.67);
    let rim = white().opacity(0.175);
    let glow = white().opacity(0.056);
    vec![
        BoxShadow::new(px(0.), px(5.), black().opacity(0.066)).blur_radius(px(8.)),
        BoxShadow::new(px(-1.), px(0.), edge),
        BoxShadow::new(px(1.), px(0.), edge),
        BoxShadow::new(px(0.), px(1.), rim).inset(),
        BoxShadow::new(px(0.), px(-1.), rim).inset(),
        BoxShadow::new(px(0.), px(2.), glow)
            .blur_radius(px(2.5))
            .inset(),
        BoxShadow::new(px(0.), px(-2.), glow)
            .blur_radius(px(2.5))
            .inset(),
    ]
}

fn surface_shadows(cx: &App, blur: f32, opacity: f32) -> Vec<BoxShadow> {
    let dark = cx.theme().is_dark();
    let rim = label(cx).opacity(if dark { 0.15 } else { 0.08 });
    let edge = label(cx).opacity(if dark { 0.08 } else { 0.20 });
    let shade = black().opacity(opacity);
    let hairline = px(0.5);
    vec![
        BoxShadow::new(px(0.), px(6.), shade).blur_radius(px(blur)),
        BoxShadow::new(px(0.), px(0.), rim).spread_radius(hairline),
        BoxShadow::new(-hairline, px(0.), edge),
        BoxShadow::new(hairline, px(0.), edge),
    ]
}

pub fn inline_card(panel: Div, cx: &App) -> Div {
    let alpha = if cx.theme().is_dark() { 0.35 } else { 0.115 };
    card_surface(panel, surface_shadows(cx, 18., alpha), cx)
}

pub fn raised_card(panel: Div, cx: &App) -> Div {
    card_surface(panel, elevation(cx), cx)
}

fn card_surface(panel: Div, mut shadows: Vec<BoxShadow>, cx: &App) -> Div {
    let theme = cx.theme();
    let paper = composer_fill(cx);
    if theme.is_dark() {
        return panel.bg(paper).shadow(shadows);
    }
    let wash = theme.foreground.opacity(0.032);
    shadows.extend([
        BoxShadow::new(px(0.), px(9.), wash)
            .blur_radius(px(6.))
            .spread_radius(px(5.))
            .inset(),
        BoxShadow::new(px(0.), px(10.), theme.background)
            .blur_radius(px(3.))
            .spread_radius(px(-6.))
            .inset(),
    ]);
    panel.bg(paper).shadow(shadows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_tracks_the_dark_window_tint_and_preserves_the_light_surface() {
        let bytes = |color: Hsla| {
            let gpui::Rgba { r, g, b, .. } = color.into();
            [r, g, b].map(|v| (v * 255.).round() as u8)
        };
        let backdrop = rgb(0x20222e).into();
        assert_eq!(bytes(picker_surface(backdrop, true)), [56, 58, 72]);
        assert_eq!(bytes(picker_surface(white(), false)), [254; 3]);
        assert_ne!(
            picker_surface(black(), true),
            picker_surface(backdrop, true)
        );
    }
}
