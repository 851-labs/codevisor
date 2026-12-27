use desktop_ui::{Activate, row, system_icon};
use gpui::{
    App, Bounds, FontWeight, Overflow, SharedString, StyleRefinement, TextAlign, TextRun, Window,
    canvas, fill, point, prelude::*, px, rems, size,
};
use gpui_base::text::{CodeBlock, TextViewStyle};
use gpui_component::{ActiveTheme, text::TextView};
use gpui_kit_assets::IconName;

pub(super) fn style(view: TextViewStyle, cx: &App) -> TextViewStyle {
    let metrics = desktop_ui::dimensions(cx).transcript;
    let mut frame = StyleRefinement::default()
        .border_0()
        .rounded(px(metrics.code_radius))
        .px(px(metrics.code_padding))
        .mt(px(metrics.code_gap))
        .pt(px(metrics.code_header + metrics.code_padding + 1.))
        .pb(px(metrics.code_padding))
        .font_family(desktop_ui::source::family(cx))
        .font_features(desktop_ui::source::TABULAR_DIGITS.clone())
        .text_size(px(metrics.code_size))
        .line_height(px(metrics.code_line_height));
    frame.overflow.x = Some(Overflow::Hidden);
    frame.overflow.y = Some(Overflow::Hidden);
    let background = if cx.theme().is_dark() {
        cx.theme().muted
    } else {
        gpui::rgb(0xf0f0f0).into()
    };
    view.with_code_background(background).with_code_block(frame)
}

fn title(language: Option<&str>) -> SharedString {
    language
        .and_then(|info| info.split_whitespace().next())
        .filter(|lang| lang.len() <= 48 && !lang.chars().any(char::is_control))
        .unwrap_or("Code")
        .to_uppercase()
        .into()
}

pub(super) fn header(block: &CodeBlock, window: &Window, cx: &App) -> impl IntoElement + use<> {
    let code = block.code();
    let metrics = desktop_ui::dimensions(cx).transcript;
    let height = px(metrics.code_header);
    let inset = px(metrics.code_padding + 2.);
    let label = title(block.lang().as_deref());
    let mut font = gpui::font(cx.theme().font_family.clone());
    font.weight = FontWeight::SEMIBOLD;
    let color = if cx.theme().is_dark() {
        cx.theme().muted_foreground
    } else {
        gpui::rgb(0x797979).into()
    };
    let divider = cx.theme().foreground.opacity(0.12);
    let offset = rems(0.5).to_pixels(window.rem_size());
    let chrome = canvas(
        |_, window, _| window.content_mask().bounds,
        move |button, frame, window, cx| {
            let top = button.top() - offset;
            let origin = point(frame.left(), top + height - px(0.5));
            window.paint_quad(fill(
                Bounds::new(origin, size(frame.size.width, px(1.))),
                divider,
            ));
            let run = TextRun {
                len: label.len(),
                font,
                color,
                background_color: None,
                underline: None,
                strikethrough: None,
            };
            let line = window
                .text_system()
                .shape_line(label, px(10.), &[run], None);
            let left = frame.left() + inset;
            if left + line.width + inset <= button.left() {
                let _ = line.paint(point(left, top), height, TextAlign::Left, None, window, cx);
            }
        },
    )
    .absolute()
    .inset_0();
    row()
        .id("copy")
        .role(gpui::Role::Button)
        .aria_label("Copy code")
        .h(height - offset * 2.)
        .px(inset - offset)
        .gap(px(4.))
        .text_size(px(11.))
        .text_color(color)
        .font_family(cx.theme().font_family.clone())
        .cursor_pointer()
        .hover(|style| style.text_color(cx.theme().foreground))
        .child(chrome)
        .child(system_icon("doc.on.doc", IconName::Copy, 12).points(10))
        .child("Copy")
        .on_activate(move |_, _, cx| {
            cx.stop_propagation();
            crate::media::copy_text(code.to_string(), cx);
        })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_uses_only_the_language_and_never_renders_arbitrary_metadata() {
        assert_eq!(title(Some("  javascript title=demo.js")), "JAVASCRIPT");
        assert_eq!(title(Some("c++")), "C++");
        assert_eq!(title(Some(" ")), "CODE");
        assert_eq!(title(Some(&"a".repeat(49))), "CODE");
        assert_eq!(title(None), "CODE");
    }
}
