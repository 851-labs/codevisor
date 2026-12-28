use desktop_ui::{icon, row};
use gpui::{
    Bounds, Corners, Div, Pixels, RenderImage, canvas, linear_color_stop, linear_gradient,
    prelude::*, px, rgb,
};
use gpui_kit_assets::IconName;
use std::sync::Arc;

pub(crate) fn avatar(symbol: IconName, portrait: Option<Arc<RenderImage>>, size: f32) -> Div {
    let slot = row()
        .relative()
        .size(px(size))
        .flex_shrink_0()
        .justify_center()
        .rounded_full()
        .overflow_hidden();
    if let Some(picture) = portrait {
        slot.bg(gradient(0xf7f7f7, 0xe0e0e0)).child(
            canvas(
                |_, _, _| (),
                move |bounds, _, window, _| {
                    let radius = Corners::all(bounds.size.width / 2.);
                    let _ = window.paint_image(
                        bounds,
                        portrait_frame(bounds, window.scale_factor()),
                        radius,
                        picture,
                        0,
                        false,
                    );
                },
            )
            .size_full(),
        )
    } else {
        slot.bg(gradient(0xa6abb8, 0x858a94))
            .child(icon(symbol, size * 0.45).text_color(gpui::white()))
    }
}

fn portrait_frame(slot: Bounds<Pixels>, density: f32) -> Bounds<Pixels> {
    let mut frame = slot.dilate(slot.size.width * 0.16);
    frame.origin.y += slot.size.height * 0.12;
    frame.map(|pt| (pt * density).round() / density)
}

fn gradient(top: u32, bottom: u32) -> gpui::Background {
    linear_gradient(
        180.,
        linear_color_stop(rgb(top), 0.),
        linear_color_stop(rgb(bottom), 1.),
    )
}

pub(crate) fn symbol(name: Option<&str>) -> IconName {
    match name.unwrap_or_default() {
        "brain" => IconName::Brain,
        "wand.and.stars" => IconName::WandSparkles,
        "hammer" => IconName::Hammer,
        "wrench.and.screwdriver" => IconName::Wrench,
        "ladybug" | "ant" => IconName::Bug,
        "shield.lefthalf.filled" => IconName::Shield,
        "magnifyingglass" => IconName::Search,
        "doc.text" => IconName::FileText,
        "book" => IconName::Book,
        "paintbrush" => IconName::Paintbrush,
        "chart.line.uptrend.xyaxis" => IconName::ChartLine,
        "bolt" => IconName::Bolt,
        "flame" => IconName::Flame,
        "leaf" => IconName::Leaf,
        "paperplane" => IconName::Send,
        "bell" => IconName::Bell,
        "star" => IconName::Star,
        "cpu" => IconName::Cpu,
        _ => IconName::Sparkles,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    #[test]
    fn portrait_samples_whole_pixels_while_the_circle_stays_at_the_slot_size() {
        let slot = Bounds::new(point(px(435.), px(183.)), size(px(18.), px(18.)));
        for (scale, top) in [(1., 182.), (2., 182.5)] {
            let frame = portrait_frame(slot, scale);
            assert_eq!(frame.origin, point(px(432.), px(top)));
            assert_eq!(frame.size, size(px(24.), px(24.)));
            assert_eq!(slot.intersect(&frame), slot);
        }
    }
}
