use super::MessageStyle;
use crate::{
    TranscriptPane,
    cache::{Display, Jump, Message, Snapshot},
};
use desktop_ui::{column, muted, row};
use gpui::{
    AnyElement, App, Context, HighlightStyle, InteractiveText, Role, StyledText, UnderlineStyle,
    WeakEntity, combine_highlights, div, list, prelude::*, px,
};
use gpui_component::{ActiveTheme, Theme, scroll::Scrollbar};
use std::{ops::Range, rc::Rc, sync::Arc};

const OPPOSITE_GAP: f32 = 40.;

impl Display {
    pub(super) fn view(
        &self,
        transcript: &TranscriptPane,
        cx: &Context<TranscriptPane>,
    ) -> impl IntoElement + use<> {
        let bot = transcript.conversation.is_some();
        let status = if transcript.connection.is_some() {
            "Offline · Cached messages · Retrying…"
        } else {
            "Cached messages · Updating…"
        };
        let snapshot = self.snapshot.clone();
        let pane = cx.weak_entity();
        let jump = self.jump.clone();
        let messages = list(self.list.clone(), move |index, _, cx| {
            message(
                &snapshot,
                index,
                bot,
                jump.as_ref().filter(|j| j.target == index),
                pane.clone(),
                cx,
            )
        });
        column()
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .text_size(px(13.))
            .text_color(cx.theme().foreground)
            .child(
                row()
                    .id("cached-transcript-status")
                    .role(Role::Status)
                    .aria_label(status)
                    .justify_center()
                    .flex_none()
                    .py(px(5.))
                    .text_size(px(12.))
                    .child(muted(status, cx)),
            )
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .child(messages.size_full())
                    .child(Scrollbar::vertical(&self.list)),
            )
    }
}

fn message(
    snapshot: &Arc<Snapshot>,
    index: usize,
    bot: bool,
    jump: Option<&Rc<Jump>>,
    pane: WeakEntity<TranscriptPane>,
    cx: &App,
) -> AnyElement {
    let message = &snapshot.messages[index];
    let style = MessageStyle::text(message.user, bot);
    let highlighted = jump.and_then(|jump| jump.passage.clone());
    let text = styled(message, style, highlighted.clone(), cx);
    let layout = text.layout().clone();
    let content = if message.links.is_empty() {
        text.into_any_element()
    } else {
        let owner = pane.clone();
        let current = Arc::downgrade(snapshot);
        let ranges = message
            .links
            .iter()
            .map(|link| link.label.clone())
            .collect();
        InteractiveText::new(("cached-quotes", index), text)
            .on_click(ranges, move |quote, _, cx| {
                if let Some(snapshot) = current.upgrade() {
                    let _ = owner.update(cx, |pane, cx| {
                        pane.cached_quote(&snapshot, index, quote, cx)
                    });
                }
            })
            .into_any_element()
    };
    let text = style
        .frame(div(), cx)
        .max_w_full()
        .min_w_0()
        .line_height(px(20.))
        .whitespace_normal()
        .when(jump.is_some() && highlighted.is_none(), |d| {
            if style == MessageStyle::BotOutgoing {
                d.bg(cx.theme().primary.blend(style.quote_highlight(cx.theme())))
            } else {
                d.rounded_md().bg(cx.theme().primary.opacity(0.22))
            }
        })
        .when_some(jump.cloned().zip(highlighted), |d, (jump, range)| {
            d.on_children_prepainted(move |_, _, cx| {
                if jump.align.replace(false)
                    && let Some(point) = layout.position_for_index(range.start)
                {
                    let owner = pane.clone();
                    let jump = jump.clone();
                    cx.defer(move |cx| {
                        let _ = owner
                            .update(cx, |pane, cx| pane.align_cached_quote(&jump, point.y, cx));
                    });
                }
            })
        })
        .child(content);
    row()
        .w_full()
        .justify_center()
        .px(px(24.))
        .py(px(12.))
        .child(
            column()
                .w_full()
                .max_w(px(832.))
                .min_w_0()
                .when(message.user, |d| d.items_end().pl(px(OPPOSITE_GAP)))
                .when(style == MessageStyle::BotIncoming, |d| {
                    d.items_start().pr(px(OPPOSITE_GAP))
                })
                .child(text),
        )
        .into_any_element()
}

fn styled(
    message: &Message,
    style: MessageStyle,
    highlight: Option<Range<usize>>,
    cx: &App,
) -> StyledText {
    let text = StyledText::new(message.text.to_string());
    if message.links.is_empty() && highlight.is_none() {
        return text;
    }
    text.with_highlights(quote_highlights(message, style, highlight, cx.theme()))
}

fn quote_highlights(
    message: &Message,
    style: MessageStyle,
    highlight: Option<Range<usize>>,
    theme: &Theme,
) -> impl Iterator<Item = (Range<usize>, HighlightStyle)> {
    let links = message.links.iter().map(move |link| {
        (
            link.label.clone(),
            HighlightStyle {
                color: Some(style.ink(theme.link)),
                underline: Some(UnderlineStyle {
                    thickness: px(1.),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
    });
    let passage = highlight.map(|range| {
        (
            range,
            HighlightStyle {
                background_color: Some(style.quote_highlight(theme)),
                ..Default::default()
            },
        )
    });
    combine_highlights(links, passage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::Item, tests::page};

    #[test]
    fn cached_quote_links_keep_their_ink_and_underline_during_a_reveal() {
        let mut history = page(Vec::new(), 1, None);
        history.items = vec![
            Item {
                id: "first".into(),
                role: "assistant".into(),
                text: "Hello".into(),
                ..Item::default()
            },
            Item {
                id: "second".into(),
                role: "user".into(),
                text:
                    r#"<codevisor-quote role="assistant" message="first">Hello</codevisor-quote>"#
                        .into(),
                ..Item::default()
            },
        ];
        let saved = Snapshot::capture(&history);
        let reply = &saved.messages[1];
        let mut theme = Theme::default();
        theme.primary = gpui::rgb(0x1374ef).into();
        theme.link = gpui::rgb(0x1155cc).into();
        for (bot, ink) in [(true, gpui::white()), (false, theme.link)] {
            let style = MessageStyle::text(reply.user, bot);
            let passage = Some(0..reply.text.len());
            let (range, mark) = quote_highlights(reply, style, passage, &theme)
                .next()
                .unwrap();
            assert_eq!(&reply.text[range], "“Hello”");
            assert_eq!(mark.color, Some(ink));
            assert!(mark.underline.is_some());
            let tint = mark.background_color.unwrap();
            if bot {
                assert!(theme.primary.blend(tint).l < theme.primary.l);
            } else {
                assert_eq!(tint, theme.primary.opacity(0.28));
            }
        }
    }
}
