use crate::render::MessageStyle;
use desktop_ui::typography::SYSTEM_MEDIUM;
use gpui::{App, FontWeight, Window, div, prelude::*, px};
use gpui_base::text::{
    InlineElement, InlineRenderContext, MarkdownExtensions, MarkdownNode, MarkdownParseContext,
    MarkdownPlugin, markdown_ast::Node,
};
use gpui_kit_assets::IconName;
use std::sync::LazyLock;

#[cfg(all(test, feature = "ui-frames"))]
mod tests;

pub(super) const BADGE: &str = "codevisor-quote-badge";
const BADGE_HEIGHT: f32 = 16.;
const TITLE_LIMIT: f32 = 12. * 13.;
struct QuoteBadge(MessageStyle);

pub(crate) fn enabled(row: &crate::rows::Row) -> bool {
    matches!(row.kind, crate::rows::Kind::User)
        && row
            .text()
            .is_some_and(|text| text.contains("<codevisor-quote"))
}

pub(crate) fn extensions() -> MarkdownExtensions {
    for_message(MessageStyle::Prompt)
}

pub(crate) fn for_message(style: MessageStyle) -> MarkdownExtensions {
    static STANDARD: LazyLock<MarkdownExtensions> =
        LazyLock::new(|| MarkdownExtensions::default().plugin(QuoteBadge(MessageStyle::Prompt)));
    static OUTGOING: LazyLock<MarkdownExtensions> = LazyLock::new(|| {
        MarkdownExtensions::default().plugin(QuoteBadge(MessageStyle::BotOutgoing))
    });
    if style == MessageStyle::BotOutgoing {
        OUTGOING.clone()
    } else {
        STANDARD.clone()
    }
}

impl MarkdownPlugin for QuoteBadge {
    fn name(&self) -> &'static str {
        BADGE
    }

    fn parse(&self, node: &Node, _: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        let Node::Image(image) = node else {
            return None;
        };
        if image.url != BADGE || image.title.is_some() || image.alt.is_empty() {
            return None;
        }
        let label = &image.alt;
        Some(MarkdownNode::new(self.name(), label.clone()).text(format!("“{label}”")))
    }

    fn render_inline(
        &self,
        node: &MarkdownNode,
        context: &InlineRenderContext,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<InlineElement> {
        let label = node.data::<String>().cloned().unwrap_or_default();
        let ink = self.0.ink(desktop_ui::material::label(cx));
        let mut style = context.text_style().clone();
        let line = window.text_system().shape_line(
            " ".into(),
            context.font_size(),
            &[style.to_run(1)],
            None,
        );
        let baseline = (context.line_height() + line.ascent - line.descent) / 2.;
        style.font_weight = SYSTEM_MEDIUM;
        let width = window
            .text_system()
            .layout_line(&label, px(12.), &[style.to_run(label.len())], None)
            .width
            .ceil()
            .min(px(TITLE_LIMIT));
        let badge = desktop_ui::row()
            .h(px(BADGE_HEIGHT))
            .px(px(6.))
            .gap(px(4.))
            .rounded(px(5.))
            .bg(ink.opacity(0.12))
            .child(
                desktop_ui::system_icon("text.quote", IconName::Quote, 13)
                    .points(10.2)
                    .natural_size()
                    .weight(FontWeight::SEMIBOLD)
                    .color(ink.opacity(0.36)),
            )
            .child(
                div()
                    .w(width)
                    .text_size(px(12.))
                    .line_height(px(BADGE_HEIGHT))
                    .font_weight(SYSTEM_MEDIUM)
                    .text_color(self.0.ink(desktop_ui::material::label(cx).opacity(0.85)))
                    .truncate()
                    .child(label),
            );
        let attachment = div().h(px(BADGE_HEIGHT + 1.)).child(badge);
        Some(InlineElement::new(attachment).with_baseline(baseline))
    }
}
