use crate::{
    TranscriptPane,
    cache::{Display, Jump, Message, Snapshot},
};
use desktop_ui::{column, muted, row};
use gpui::{
    AnyElement, App, Context, HighlightStyle, InteractiveText, Role, StyledText, UnderlineStyle,
    WeakEntity, combine_highlights, div, list, prelude::*, px,
};
use gpui_component::{ActiveTheme, scroll::Scrollbar};
use std::{rc::Rc, sync::Arc};

impl Display {
    pub(super) fn view(
        &self,
        offline: bool,
        cx: &Context<TranscriptPane>,
    ) -> impl IntoElement + use<> {
        let status = if offline {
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
    jump: Option<&Rc<Jump>>,
    pane: WeakEntity<TranscriptPane>,
    cx: &App,
) -> AnyElement {
    let message = &snapshot.messages[index];
    let highlighted = jump.and_then(|jump| jump.passage.clone());
    let text = styled(message, highlighted.clone(), cx);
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
    let tint = if cx.theme().is_dark() { 0.12 } else { 0.078 };
    let text = div()
        .max_w_full()
        .min_w_0()
        .line_height(px(20.))
        .whitespace_normal()
        .when(message.user, |d| {
            d.px(px(12.))
                .py(px(8.))
                .rounded(px(16.))
                .bg(cx.theme().foreground.opacity(tint))
        })
        .when(jump.is_some() && highlighted.is_none(), |d| {
            d.rounded_md().bg(cx.theme().primary.opacity(0.22))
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
                .when(message.user, |d| d.items_end().pl(px(40.)))
                .child(text),
        )
        .into_any_element()
}

fn styled(message: &Message, highlight: Option<std::ops::Range<usize>>, cx: &App) -> StyledText {
    let text = StyledText::new(message.text.to_string());
    if message.links.is_empty() && highlight.is_none() {
        return text;
    }
    let links = message.links.iter().map(|link| {
        (
            link.label.clone(),
            HighlightStyle {
                color: Some(cx.theme().link),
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
                background_color: Some(cx.theme().primary.opacity(0.28)),
                ..Default::default()
            },
        )
    });
    text.with_highlights(combine_highlights(links, passage))
}
