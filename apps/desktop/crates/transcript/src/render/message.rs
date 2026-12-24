use super::chevron;
use crate::{
    TranscriptPane,
    rows::{self, Row},
};
use chrono::Utc;
use desktop_ui::{column, muted, row};
use gpui::{AnyElement, Context, Role, prelude::*, px, rgb};
use gpui_component::ActiveTheme;

impl TranscriptPane {
    pub(super) fn user_message(
        &mut self,
        index: usize,
        message: &Row,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let item = &message.turn.item;
        let mut stack = column().items_end().w_full().gap(px(8.));
        if !item.attachments.is_empty() {
            stack = stack.child(self.user_attachments(&message.id, &item.attachments, cx));
        }
        if !item.text.is_empty() {
            stack = stack.child(self.document(index, message, cx));
        }
        if let Some(delivery) = self.delivery(message, cx) {
            stack = column()
                .w_full()
                .items_end()
                .gap(px(4.))
                .child(stack)
                .child(delivery);
        }
        stack
            .when_some(item.attribution.as_ref(), |stack, attribution| {
                let sender = attribution.sender();
                column()
                    .items_end()
                    .w_full()
                    .gap(px(4.))
                    .child(stack)
                    .child(
                        muted(format!("via {sender}"), cx)
                            .id("app-attribution")
                            .aria_label(format!("Sent by {sender}"))
                            .text_size(px(11.))
                            .max_w(gpui::relative(1.))
                            .truncate(),
                    )
            })
            .pl(px(40.))
            .into_any_element()
    }

    pub(super) fn worked_header(
        &self,
        message: &Row,
        implementation: bool,
        expanded: Option<bool>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let color = if cx.theme().is_dark() {
            cx.theme().muted_foreground
        } else {
            rgb(0x808080).into()
        };
        let title = rows::worked(&message.turn, implementation, Utc::now());
        let label = row()
            .gap(px(6.))
            .line_height(px(18.))
            .text_size(px(12.))
            .text_color(color)
            .child(title.clone());
        let Some(expanded) = expanded else {
            return label.into_any_element();
        };
        let id = message.id.clone();
        label
            .id("disclosure")
            .role(Role::Button)
            .aria_label(title)
            .aria_expanded(expanded)
            .cursor_pointer()
            .hover(|s| s.text_color(cx.theme().foreground))
            .child(row().opacity(0.5).child(chevron(expanded)))
            .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
            .into_any_element()
    }
}
