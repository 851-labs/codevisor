use crate::render::MessageStyle;
use gpui::{App, IntoElement, Window, prelude::*, px};
use gpui_base::text::{
    MarkdownExtensions, MarkdownNode, MarkdownParseContext, MarkdownPlugin, markdown_ast::Node,
};
use gpui_kit_assets::IconName;
use std::sync::LazyLock;

#[cfg(all(test, feature = "ui-frames"))]
mod tests;

pub(super) const LEADING: &str = "![](codevisor-quote-open)";
pub(super) const TRAILING: &str = "![](codevisor-quote-close)";
struct QuoteIcon(MessageStyle);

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
        LazyLock::new(|| MarkdownExtensions::default().plugin(QuoteIcon(MessageStyle::Prompt)));
    static OUTGOING: LazyLock<MarkdownExtensions> = LazyLock::new(|| {
        MarkdownExtensions::default().plugin(QuoteIcon(MessageStyle::BotOutgoing))
    });
    if style == MessageStyle::BotOutgoing {
        OUTGOING.clone()
    } else {
        STANDARD.clone()
    }
}

impl MarkdownPlugin for QuoteIcon {
    fn name(&self) -> &'static str {
        "codevisor-quote-icon"
    }

    fn parse(&self, node: &Node, cx: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        if !matches!(node, Node::Image(_)) {
            return None;
        }
        match cx.node_source(node)? {
            LEADING => Some(MarkdownNode::new(self.name(), true).text("“")),
            TRAILING => Some(MarkdownNode::new(self.name(), false).text("”")),
            _ => None,
        }
    }

    fn render(&self, node: &MarkdownNode, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let leading = node.data::<bool>() == Some(&true);
        desktop_ui::row()
            .w(px(if leading { 21. } else { 5. }))
            .h(px(16.))
            .justify_center()
            .when(leading, |box_| {
                box_.child(
                    desktop_ui::system_icon("text.quote", IconName::Quote, 14)
                        .points(11)
                        .color(self.0.ink(desktop_ui::material::label(cx)).opacity(0.6)),
                )
            })
    }
}
