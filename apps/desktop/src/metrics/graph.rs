use gpui::{
    Bounds, Hsla, IntoElement, Pixels, Styled, Window, canvas, fill, point, px, rgb, size, white,
};

const DASH: f32 = 3.;
const SPACING: f32 = 1.5;

pub(super) fn frame_tint(milliseconds: f64, target: f64) -> Hsla {
    tint(milliseconds, target * 1.25, target * 2.25)
}

fn bar_tint(milliseconds: f32) -> Hsla {
    tint(milliseconds.into(), 18., 34.).opacity(0.9)
}

fn tint(milliseconds: f64, warning: f64, slow: f64) -> Hsla {
    if milliseconds < warning {
        rgb(0x30d158).into()
    } else if milliseconds < slow {
        rgb(0xffd60a).into()
    } else {
        rgb(0xff9f0a).into()
    }
}

pub(super) fn meter(samples: Vec<f32>) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            let maximum = samples.iter().copied().fold(33.33, f32::max).min(100.);
            threshold(bounds, maximum, window);
            bars(bounds, &samples, maximum, window);
        },
    )
    .w_full()
    .h(px(52.))
    .rounded(px(4.))
    .bg(white().opacity(0.055))
}

fn threshold(bounds: Bounds<Pixels>, maximum: f32, window: &mut Window) {
    let y = bounds.bottom() - bounds.size.height * (16.67 / maximum);
    let mut x = bounds.left();
    while x < bounds.right() {
        let width = px(DASH).min(bounds.right() - x);
        let dash = Bounds::new(point(x, y), size(width, px(1.)));
        window.paint_quad(fill(dash, white().opacity(0.16)));
        x += px(DASH * 2.);
    }
}

fn bars(bounds: Bounds<Pixels>, samples: &[f32], maximum: f32, window: &mut Window) {
    if samples.is_empty() {
        return;
    }
    let count = samples.len() as f32;
    let width = ((bounds.size.width - px(SPACING * (count - 1.))) / count).max(px(1.));
    for (index, &sample) in samples.iter().enumerate() {
        let height = (bounds.size.height * (sample.min(maximum) / maximum)).max(px(1.));
        let x = bounds.left() + (width + px(SPACING)) * index as f32;
        let rect = Bounds::new(point(x, bounds.bottom() - height), size(width, height));
        window.paint_quad(fill(rect, bar_tint(sample)).corner_radii(px(1.)));
    }
}

pub(super) fn gauge() -> impl IntoElement {
    canvas(
        |_, _, _| (),
        |bounds, _, window, _| {
            let center = bounds.center() + point(px(0.), px(1.));
            let color = white().opacity(0.72);
            for index in -4..=4 {
                let angle = index as f32 * std::f32::consts::FRAC_PI_6;
                let dot = center + point(px(5.5 * angle.sin()), px(-5.5 * angle.cos()));
                let rect = Bounds::centered_at(dot, size(px(1.6), px(1.6)));
                window.paint_quad(fill(rect, color).corner_radii(px(0.8)));
            }
            let needle = Bounds::new(center - point(px(0.75), px(3.8)), size(px(1.5), px(4.)));
            window.paint_quad(fill(needle, color).corner_radii(px(0.75)));
            let hub = Bounds::centered_at(center, size(px(3.), px(3.)));
            window.paint_quad(fill(hub, color).corner_radii(px(1.5)));
        },
    )
    .size(px(13.))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readout_tracks_display_budget_while_graph_uses_fixed_latency_bands() {
        let fast = frame_tint(16., 1000. / 60.);
        let warning = frame_tint(16., 1000. / 120.);
        let slow = frame_tint(20., 1000. / 120.);
        assert_ne!(fast, warning);
        assert_ne!(warning, slow);
        assert_eq!(bar_tint(16.), fast.opacity(0.9));
        assert_eq!(bar_tint(18.), warning.opacity(0.9));
        assert_eq!(bar_tint(34.), slow.opacity(0.9));
    }
}
