use gpui::{
    BoxShadow, Div, Hsla, Rgba, black, div, linear_color_stop, linear_gradient, prelude::*, px,
    rgb, white,
};

pub(super) fn capsule(body: Div, backdrop: Hsla, dark: bool) -> Div {
    body.rounded_full().child(Capsule { backdrop, dark })
}

#[derive(IntoElement)]
struct Capsule {
    backdrop: Hsla,
    dark: bool,
}

impl RenderOnce for Capsule {
    fn render(self, window: &mut gpui::Window, _: &mut gpui::App) -> impl IntoElement {
        let pixel = 1. / window.scale_factor().max(1.);
        paint(self.backdrop, self.dark, pixel)
    }
}

fn paint(backdrop: Hsla, dark: bool, pixel: f32) -> Div {
    let tint = if dark {
        Hsla::from(rgb(0xc3ccff))
    } else {
        white()
    };
    let tinting = |fraction| backdrop.blend(tint.opacity(fraction));
    let (upper, lower) = if dark {
        (tinting(0.171), tinting(0.185))
    } else {
        (tinting(0.21), tinting(0.51))
    };
    let surface = linear_gradient(
        180.,
        linear_color_stop(upper, 0.28),
        linear_color_stop(lower, 0.73),
    );
    let gloss = |direction, strength, span| {
        layer().bg(linear_gradient(
            direction,
            linear_color_stop(tint.opacity(strength), 0.),
            linear_color_stop(tint.opacity(0.), span),
        ))
    };
    let shade = black().opacity(0.018);
    let rim = black().opacity(if dark { 0. } else { 0.084 });
    layer()
        .shadow(vec![
            BoxShadow::new(px(0.), px(4.), shade).blur_radius(px(9.)),
            BoxShadow::new(px(0.), px(0.), rim).spread_radius(px(0.5)),
        ])
        .child(
            layer()
                .left(px(-pixel))
                .right(px(-pixel))
                .bg(black().opacity(if dark { 0.59 } else { 0.18 })),
        )
        .child(layer().bg(surface))
        .child(gloss(180., if dark { 0.082 } else { 0.57 }, 0.18))
        .child(gloss(0., if dark { 0.056 } else { 0.18 }, 0.15))
        .child(gloss(180., if dark { 0.319 } else { 1. }, 0.04))
        .child(gloss(0., if dark { 0.328 } else { 1. }, 0.04))
}

fn layer() -> Div {
    div().absolute().inset_0().rounded_full()
}

pub fn sidebar_tint(surface: Hsla, dark: bool, heading: bool) -> Hsla {
    let amount = match (dark, heading) {
        (true, _) => 0.30,
        (false, true) => -0.30,
        (false, false) => -0.40,
    };
    let Rgba { r, g, b, .. } = surface.into();
    let shift = |v: f32| (v + amount).clamp(0., 1.);
    Rgba {
        r: shift(r),
        g: shift(g),
        b: shift(b),
        a: 1.,
    }
    .into()
}
