use desktop_media::document::code;
use gpui::{App, Overflow, SharedString, StyleRefinement, prelude::*, px};
use gpui_base::text::TextViewStyle;
use gpui_component::{ActiveTheme, text::TextView};

#[cfg(all(test, feature = "ui-frames"))]
mod tests;

pub(super) fn style(view: TextViewStyle, cx: &App) -> TextViewStyle {
    let background = if cx.theme().is_dark() {
        cx.theme().muted
    } else {
        gpui::rgb(0xf0f0f0).into()
    };
    view.with_code_background(background)
        .with_code_block(code::frame(cx))
}

pub(crate) fn fenced(chunk: &str, language: &str) -> SharedString {
    let ticks = chunk
        .split(|c| c != '`')
        .map(str::len)
        .max()
        .unwrap_or_default();
    let fence = "`".repeat((ticks + 1).max(3));
    let newline = if chunk.ends_with('\n') { "" } else { "\n" };
    format!("{fence}{language}\n{chunk}{newline}{fence}").into()
}

pub(crate) fn code(source: SharedString, id: String) -> TextView {
    code_block(source, id, 360.)
}

pub(crate) fn code_block(source: SharedString, id: String, height: f32) -> TextView {
    let mut style = StyleRefinement::default().max_h(px(height));
    style.overflow.y = Some(Overflow::Scroll);
    TextView::markdown(id, source)
        .style(gpui_component::text::TextViewStyle::default().code_block(style))
        .scrollable(false)
        .selectable(true)
        .code_block_actions(|block, _, cx| super::copy_button(block.code(), cx))
}
