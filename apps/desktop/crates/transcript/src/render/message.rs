use super::worked;
use crate::{
    TranscriptPane,
    rows::{self, Row},
};
use chrono::Utc;
use desktop_ui::{Activate, Spinner, column, muted, row};
use gpui::{AnyElement, Context, Role, prelude::*, px, rgb};
use gpui_component::{ActiveTheme, Sizable};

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
            .w_full()
            .gap(px(6.))
            .min_h(px(worked::LINE_HEIGHT))
            .line_height(px(worked::LINE_HEIGHT))
            .text_size(px(12.))
            .text_color(color)
            .child(title.clone());
        let request = message.worked_request();
        let loading = request
            .as_ref()
            .is_some_and(|request| self.pending.contains(request));
        let header = if let Some(expanded) = expanded {
            let id = message.id.clone();
            label
                .id("disclosure")
                .role(Role::Button)
                .aria_label(title)
                .aria_expanded(expanded)
                .cursor_pointer()
                .hover(|s| s.text_color(cx.theme().foreground))
                .when(loading, |d| d.child(Spinner::new().xsmall()))
                .when(!loading, |d| d.child(worked::indicator(expanded)))
                .on_activate(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx)))
                .into_any_element()
        } else {
            label.into_any_element()
        };
        let Some(request) = request.filter(|r| self.errors.contains_key(r)) else {
            return header;
        };
        column()
            .gap(px(6.))
            .child(header)
            .child(self.load_control(request, "Show earlier work", cx))
            .into_any_element()
    }
}
