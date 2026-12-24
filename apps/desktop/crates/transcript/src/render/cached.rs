use crate::cache::{Display, Message};
use desktop_ui::{column, muted, row};
use gpui::{AnyElement, App, Role, div, list, prelude::*, px};
use gpui_component::{ActiveTheme, scroll::Scrollbar};

impl Display {
    pub(super) fn view(&self, offline: bool, cx: &App) -> impl IntoElement + use<> {
        let status = if offline {
            "Offline · Cached messages · Retrying…"
        } else {
            "Cached messages · Updating…"
        };
        let snapshot = self.snapshot.clone();
        let messages = list(self.list.clone(), move |index, _, cx| {
            message(&snapshot.messages[index], cx)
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

fn message(message: &Message, cx: &App) -> AnyElement {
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
        .child(message.text.to_string());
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
