use crate::{
    ChatPane,
    action::{Delivery, SteerAction},
    outbox::{Message, Notice},
    session::Attachment,
    upload::RUNNER_ATTACHMENTS_UNAVAILABLE,
};
use desktop_transcript::ComposerFile;
use desktop_ui::{column, icon, muted, row};
use gpui::{
    Anchor, Animation, AnimationExt, AnyElement, App, Context, Div, FontWeight, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    label::Label,
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
enum DeliveryAction {
    Steer(SteerAction),
    Retry,
    Discard,
}

impl ChatPane {
    pub(super) fn pending_messages(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if self.bot.conversation() {
            return None;
        }
        let outbox = self.outbox.read(cx);
        let mut messages = outbox
            .entries
            .messages()
            .filter(|message| message.delivery == Delivery::Steer)
            .peekable();
        messages.peek()?;
        Some(
            column()
                .id("pending-messages")
                .aria_label("Pending messages")
                .w_full()
                .min_w_0()
                .max_h(px(220.))
                .overflow_y_scroll()
                .track_scroll(&outbox.scroll)
                .gap(px(14.))
                .text_size(px(13.))
                .children(messages.map(|message| self.pending_bubble(message, cx)))
                .into_any_element(),
        )
    }

    fn pending_bubble(&self, message: Message<'_>, cx: &Context<Self>) -> AnyElement {
        let blocked = self.api.client.is_runner() && message.file_count > 0;
        let mut stack = column()
            .id(format!("pending-message-{}", message.id))
            .items_end()
            .w_full()
            .min_w_0()
            .pl(px(40.))
            .flex_none()
            .gap(px(4.));
        let body = column()
            .items_end()
            .min_w_0()
            .max_w_full()
            .gap(px(8.))
            .when(!blocked, |body| {
                body.children(
                    message
                        .attachments
                        .iter()
                        .enumerate()
                        .map(|(index, file)| attachment(message.id, index, file, cx)),
                )
            })
            .when(
                blocked || message.file_count > message.attachments.len(),
                |body| body.child(attachment_count(message.file_count, cx)),
            )
            .when(!message.text.is_empty(), |body| {
                body.child(bubble(message.text, cx))
            });
        stack = stack.child(body);
        if let Some(sender) = message.sender {
            stack = stack.child(
                muted(format!("via {sender}"), cx)
                    .id("app-attribution")
                    .aria_label(format!("Sent by {sender}"))
                    .text_size(px(11.))
                    .max_w_full()
                    .truncate(),
            );
        }
        match message.notice {
            Notice::Waiting => {
                stack =
                    stack.child(icon(IconName::Clock, 12.).text_color(cx.theme().muted_foreground))
            }
            Notice::Sending(start) => stack = stack.child(send_progress(start, cx)),
            Notice::Failed(reason) => {
                stack = stack.child(self.delivery_menu(message.id, Some(reason), blocked, cx))
            }
            Notice::WaitingOnTool => {
                stack = stack.child(self.delivery_menu(message.id, None, blocked, cx))
            }
            Notice::Accepted => {}
        }
        stack.into_any_element()
    }

    fn delivery_menu(
        &self,
        id: &str,
        error: Option<&str>,
        blocked: bool,
        cx: &Context<Self>,
    ) -> AnyElement {
        let owner = cx.weak_entity();
        let id = id.to_owned();
        let theme = cx.theme();
        let (label, symbol, color) = match error {
            Some(_) => (
                "Not Delivered",
                icon(IconName::CircleAlert, 12.).into_any_element(),
                theme.danger,
            ),
            None => {
                let hourglass = row()
                    .size(px(12.))
                    .flex_none()
                    .justify_center()
                    .rounded_full()
                    .bg(theme.muted_foreground)
                    .child(icon(IconName::Hourglass, 9.).text_color(theme.background));
                (
                    "Waiting on tool",
                    hourglass.into_any_element(),
                    theme.muted_foreground,
                )
            }
        };
        let failed = error.is_some();
        let help = if blocked {
            Some(RUNNER_ATTACHMENTS_UNAVAILABLE)
        } else {
            error
        };
        Button::new("delivery-menu")
            .ghost()
            .xsmall()
            .compact()
            .dropdown_caret(false)
            .child(
                row()
                    .gap(px(4.))
                    .text_color(color)
                    .font_weight(FontWeight::MEDIUM)
                    .text_size(px(11.))
                    .child(symbol)
                    .child(label),
            )
            .accessibility_label(label)
            .disabled(self.busy.is_some() || self.outbox.read(cx).steer_task.is_some())
            .when_some(help, |button, reason| button.tooltip(reason.to_owned()))
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                let item = |label: &'static str, icon: IconName, action| {
                    let owner = owner.clone();
                    let id = id.clone();
                    PopupMenuItem::new(label)
                        .icon(icon)
                        .on_click(move |_, _, cx| {
                            let _ =
                                owner.update(cx, |pane, cx| pane.delivery_action(action, &id, cx));
                        })
                };
                let (primary, delete) = if failed {
                    (
                        item("Try Again", IconName::RefreshCw, DeliveryAction::Retry),
                        DeliveryAction::Discard,
                    )
                } else {
                    (
                        item(
                            "Send Now",
                            IconName::CornerRightUp,
                            DeliveryAction::Steer(SteerAction::SendNow),
                        ),
                        DeliveryAction::Steer(SteerAction::Delete),
                    )
                };
                menu.when(!blocked, |menu| menu.item(primary))
                    .item(item("Delete", IconName::Trash, delete).danger())
            })
            .into_any_element()
    }

    fn delivery_action(&mut self, action: DeliveryAction, id: &str, cx: &mut Context<Self>) {
        if !self.can_compose(cx)
            || self.bot.conversation()
            || self.busy.is_some()
            || self.outbox.read(cx).steer_task.is_some()
        {
            return;
        }
        match action {
            DeliveryAction::Retry => self.retry_message(id, cx),
            DeliveryAction::Discard => self.outbox.update(cx, |outbox, cx| outbox.discard(id, cx)),
            DeliveryAction::Steer(action) => {
                self.error = None;
                self.outbox
                    .update(cx, |outbox, cx| outbox.steer(id, action, cx));
            }
        }
    }
}

fn send_progress(start: Instant, cx: &App) -> impl IntoElement + use<> {
    let color = cx.theme().muted_foreground;
    let duration = Duration::from_secs(12);
    div().with_animation(
        "sending",
        Animation::new(duration).with_max_fps(10.),
        move |row, progress| {
            let elapsed = if progress == 1. {
                duration
            } else {
                start.elapsed()
            };
            if elapsed < Duration::from_secs(1) {
                return row;
            }
            let share = (elapsed.as_secs_f32() / duration.as_secs_f32()).min(1.);
            let fill = 0.12 + 0.78 * (1. - (1. - share).powi(2));
            row.child(
                div()
                    .id("send-progress")
                    .aria_label("Sending")
                    .rounded_full()
                    .w(px(48.))
                    .h(px(4.))
                    .bg(color.opacity(0.25))
                    .child(div().rounded_full().bg(color).h_full().w(px(48. * fill))),
            )
        },
    )
}

fn bubble(text: &str, cx: &App) -> Div {
    let opacity = if cx.theme().is_dark() { 0.12 } else { 0.078 };
    let text = crate::quotes::restore(text.to_owned()).text().to_string();
    column()
        .min_w_0()
        .max_w_full()
        .px(px(12.))
        .py(px(8.))
        .rounded(px(16.))
        .bg(cx.theme().foreground.opacity(opacity))
        .line_height(px(16.))
        .child(Label::new(text).selectable(true))
}

fn attachment(
    message_id: &str,
    index: usize,
    file: &Attachment,
    cx: &Context<ChatPane>,
) -> gpui::Stateful<Div> {
    let id = message_id.to_owned();
    let file_id = file.file_id.clone();
    row()
        .id(("attachment", index))
        .role(gpui::Role::Button)
        .aria_label(format!("Open {}", file.name))
        .cursor_pointer()
        .hover(|style| style.bg(cx.theme().foreground.opacity(0.1)))
        .min_w_0()
        .max_w_full()
        .rounded(px(16.))
        .bg(cx.theme().muted)
        .px(px(12.))
        .py(px(7.))
        .gap(px(6.))
        .child(icon(IconName::File, 18.).text_color(cx.theme().muted_foreground))
        .child(
            div()
                .min_w_0()
                .max_w(px(212.))
                .truncate()
                .text_ellipsis_middle()
                .child(file.name.clone()),
        )
        .on_click(cx.listener(move |pane, _, window, cx| {
            let Some(message) = pane.outbox.read(cx).entries.messages().find(|message| {
                message.id == id
                    && message
                        .attachments
                        .get(index)
                        .is_some_and(|file| file.file_id == file_id)
            }) else {
                return;
            };
            let files = message
                .attachments
                .iter()
                .map(|file| ComposerFile::Uploaded(file.into()))
                .collect();
            pane.transcript.update(cx, |transcript, cx| {
                transcript.open_composer_attachments(files, index, window, cx);
            });
        }))
}

fn attachment_count(count: usize, cx: &App) -> Div {
    row()
        .gap(px(4.))
        .text_color(cx.theme().muted_foreground)
        .child(icon(IconName::Paperclip, 12.))
        .child(count.to_string())
}
