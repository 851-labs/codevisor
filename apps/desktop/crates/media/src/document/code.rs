use desktop_ui::{Activate, row, system_icon};
use gpui::{
    App, Bounds, ClipboardItem, Context, FontWeight, Overflow, ScrollHandle, SharedString,
    StyleRefinement, Task, TextAlign, TextRun, Window, canvas, div, fill, point, prelude::*, px,
    rems, size,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use std::time::Duration;

pub fn frame(cx: &App) -> StyleRefinement {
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
    frame
}

fn title(language: Option<&str>) -> SharedString {
    language
        .and_then(|info| info.split_whitespace().next())
        .filter(|lang| lang.len() <= 48 && !lang.chars().any(char::is_control))
        .unwrap_or("Code")
        .to_uppercase()
        .into()
}

#[derive(Default)]
struct Feedback {
    active: Option<(SharedString, Task<()>)>,
}

impl Feedback {
    fn copy(&mut self, code: SharedString, cx: &mut Context<Self>) {
        crate::clipboard::invalidate(cx);
        cx.write_to_clipboard(ClipboardItem::new_string(code.to_string()));
        let reset = cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(1500))
                .await;
            let _ = this.update(cx, |feedback, cx| {
                feedback.active = None;
                cx.notify();
            });
        });
        self.active = Some((code, reset));
        cx.notify();
    }
}

#[derive(IntoElement)]
pub struct Header {
    code: SharedString,
    label: SharedString,
    scroll: Option<ScrollHandle>,
}

impl Header {
    pub fn new(code: SharedString, language: Option<SharedString>) -> Self {
        Self {
            code,
            label: title(language.as_deref()),
            scroll: None,
        }
    }

    pub fn track_block(mut self, start: Option<usize>, window: &mut Window, cx: &mut App) -> Self {
        self.scroll = start.map(|start| {
            window
                .use_keyed_state(("codeblock-scroll", start), cx, |_, _| ScrollHandle::new())
                .read(cx)
                .clone()
        });
        self
    }
}

fn reveal_column(scroll: &ScrollHandle, window: &mut Window) {
    let Some(line) = window.take_autoscroll() else {
        return;
    };
    window.request_autoscroll(line);
    let bounds = scroll.bounds();
    if line.center().y < bounds.top() || line.center().y >= bounds.bottom() {
        return;
    }
    let mut offset = scroll.offset();
    let inset = bounds.size.width * 0.2;
    if line.left() < bounds.left() || line.right() > bounds.right() - inset {
        let x =
            (offset.x + bounds.left() + inset - line.left()).clamp(-scroll.max_offset().x, px(0.));
        if offset.x != x {
            offset.x = x;
            scroll.set_offset(offset);
            window.request_animation_frame();
        }
    }
}

impl RenderOnce for Header {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let feedback = window.use_keyed_state("copy-feedback", cx, |_, _| Feedback::default());
        let code = self.code;
        let copied = feedback
            .read(cx)
            .active
            .as_ref()
            .is_some_and(|(previous, _)| *previous == code);
        let (symbol, icon, action) = if copied {
            ("checkmark", IconName::Check, "Copied")
        } else {
            ("doc.on.doc", IconName::Copy, "Copy")
        };
        let metrics = desktop_ui::dimensions(cx).transcript;
        let height = px(metrics.code_header);
        let inset = px(metrics.code_padding + 2.);
        let label = self.label;
        let mut font = gpui::font(cx.theme().font_family.clone());
        font.weight = FontWeight::SEMIBOLD;
        let color = if cx.theme().is_dark() {
            cx.theme().muted_foreground
        } else {
            gpui::rgb(0x797979).into()
        };
        let divider = if cx.theme().is_dark() {
            gpui::white().opacity(0.095)
        } else {
            cx.theme().foreground.opacity(0.12)
        };
        let offset = rems(0.5).to_pixels(window.rem_size());
        let chrome = canvas(
            move |_, window, _| {
                if let Some(scroll) = &self.scroll {
                    reveal_column(scroll, window);
                    if !scroll.bounds().is_empty() {
                        return scroll.bounds();
                    }
                }
                window.content_mask().bounds
            },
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
            .aria_label(if copied { "Copied" } else { "Copy code" })
            .h(height - offset * 2.)
            .pl(inset - offset)
            .pr(inset + px(1.) - offset)
            .gap(px(3.))
            .text_size(px(10.))
            .font_weight(FontWeight::SEMIBOLD)
            .line_height(px(12.))
            .text_color(color)
            .font_family(cx.theme().font_family.clone())
            .cursor_pointer()
            .hover(|style| style.text_color(cx.theme().foreground))
            .child(chrome)
            .child(
                div()
                    .relative()
                    .top(px(1.))
                    .child(system_icon(symbol, icon, 14).points(13)),
            )
            .child(div().relative().top(px(-1.)).child(action))
            .on_activate(move |_, _, cx| {
                cx.stop_propagation();
                feedback.update(cx, |feedback, cx| feedback.copy(code.clone(), cx));
            })
    }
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
