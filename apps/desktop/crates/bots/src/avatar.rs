use desktop_ui::{icon, row};
use gpui::{Div, RenderImage, img, linear_color_stop, linear_gradient, prelude::*, px, rgb};
use gpui_kit_assets::IconName;
use std::sync::Arc;

/// Swift's circular avatar crops a 132% portrait, shifted down by 12%.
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
            img(picture)
                .absolute()
                .top(px(-size * 0.04))
                .left(px(-size * 0.16))
                .size(px(size * 1.32)),
        )
    } else {
        slot.bg(gradient(0xa6abb8, 0x858a94))
            .child(icon(symbol, size * 0.45).text_color(gpui::white()))
    }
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
