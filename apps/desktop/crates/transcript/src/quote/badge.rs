use crate::render::MessageStyle;
use gpui::{App, FontWeight, IntoElement, Window, div, prelude::*, px};
use gpui_base::text::{
    MarkdownExtensions, MarkdownNode, MarkdownParseContext, MarkdownPlugin, markdown_ast::Node,
};
use gpui_component::ActiveTheme;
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

    fn render(&self, node: &MarkdownNode, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let label = node.data::<String>().cloned().unwrap_or_default();
        let ink = self.0.ink(desktop_ui::material::label(cx));
        desktop_ui::row()
            .h(px(BADGE_HEIGHT))
            .px(px(6.))
            .gap(px(4.))
            .rounded(px(5.))
            .bg(ink.opacity(0.12))
            .child(
                desktop_ui::system_icon("text.quote", IconName::Quote, 14)
                    .points(10)
                    .weight(FontWeight::SEMIBOLD)
                    .color(ink.opacity(0.6)),
            )
            .child(
                div()
                    .max_w(px(TITLE_LIMIT))
                    .text_size(px(12.))
                    .line_height(px(BADGE_HEIGHT))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(self.0.foreground(cx.theme()))
                    .truncate()
                    .child(label),
            )
    }
}
