use super::Launcher;
use crate::controls::tool;
use desktop_chat::composer;
use desktop_transcript::QuotedPrompt;
use desktop_ui::{Spinner, column, row};
use gpui::{Context, Div, Role, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{MoveDown, MoveUp},
};
use gpui_kit_assets::IconName;

fn summary(text: &str) -> String {
    let prompt = QuotedPrompt::from_prompt(text);
    let mut excerpt: String = prompt.text().chars().take(180).collect();
    if excerpt.len() < prompt.text().len() {
        excerpt.push('…');
    }
    excerpt.split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Launcher {
    pub(in crate::launch) fn opening(&self, cx: &Context<Self>) -> Div {
        let first = self.editor.read(cx);
        let text = summary(&composer::prompt(first));
        let status = if self.draft.goal {
            "Setting goal…"
        } else if self.draft.identity.created() {
            "Sending…"
        } else {
            "Starting chat…"
        };
        column()
            .w_full()
            .gap(px(8.))
            .items_end()
            .child(
                column()
                    .max_w_full()
                    .rounded(px(14.))
                    .px(px(14.))
                    .py(px(10.))
                    .bg(cx.theme().muted)
                    .when(!text.is_empty(), |bubble| bubble.child(text))
                    .children(
                        self.draft
                            .files
                            .iter()
                            .map(|file| div().text_xs().truncate().child(file.label().to_owned())),
                    ),
            )
            .child(
                row()
                    .gap(px(6.))
                    .text_xs()
                    .id("opening-status")
                    .role(Role::Status)
                    .text_color(cx.theme().muted_foreground)
                    .child(Spinner::new().small())
                    .child(status),
            )
    }

    pub(in crate::launch) fn following_view(&self, cx: &Context<Self>) -> Option<Div> {
        let writing = self.writing_follow_up();
        let next = self.following.as_ref()?;
        let pending = &self.draft.next;
        if !writing && pending.is_empty() {
            return None;
        }
        let label = if writing {
            "Queued after the first message"
        } else {
            "Waiting for the first message to send"
        };
        let queue = column()
            .min_w_0()
            .gap(px(4.))
            .when(!pending.queued.is_empty(), |d| {
                d.child(
                    div()
                        .text_xs()
                        .text_color(cx.theme().muted_foreground)
                        .child(label),
                )
            })
            .children(pending.queued.iter().map(|message| {
                let id = message.id();
                row()
                    .min_w_0()
                    .gap(px(6.))
                    .text_sm()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(summary(&message.text)),
                    )
                    .child(
                        tool(
                            format!("remove-follow-up-{id}"),
                            "Remove queued message",
                            IconName::X,
                            cx,
                        )
                        .on_click(cx.listener(
                            move |this, _, window, cx| {
                                this.draft.next.queued.retain(|msg| msg.id() != id);
                                if let Some(next) = this.following.as_mut() {
                                    next.history = Default::default();
                                }
                                this.save_draft(cx);
                                this.focus(window, cx);
                                cx.notify();
                            },
                        )),
                    )
            }));
        if !writing {
            return Some(queue.when(!pending.text.is_empty(), |d| {
                d.child(
                    row()
                        .min_w_0()
                        .gap(px(6.))
                        .text_sm()
                        .child(div().text_color(cx.theme().muted_foreground).child("Draft"))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .child(summary(&pending.text)),
                        ),
                )
            }));
        }
        let editor = next.editor.clone();
        let field = composer::editor(&editor, cx);
        let clipboard = composer::quote_clipboard(&editor);
        let enabled = self.can_queue(cx);
        let hint = self
            .runner_destination()
            .then(|| desktop_chat::validate_runner_message(&pending.text, false).err())
            .flatten()
            .filter(|_| !pending.text.trim().is_empty())
            .unwrap_or("Follow-ups will queue after the first message.");
        let card = desktop_chat::composer_surface(cx)
            .p(px(11.))
            .gap(px(8.))
            .child(
                clipboard
                    .mx(px(-4.))
                    .py(px(6.))
                    .max_h(px(190.))
                    .child(field.on_paste(move |item, window, cx| {
                        composer::paste_quote(&editor, item, window, cx)
                    })),
            )
            .child(
                row()
                    .min_w_0()
                    .gap(px(8.))
                    .child(
                        div()
                            .flex_1()
                            .text_xs()
                            .text_color(cx.theme().muted_foreground)
                            .child(hint),
                    )
                    .child(
                        composer::send_button(enabled, cx)
                            .aria_label("Queue follow-up")
                            .when(enabled, |d| {
                                d.on_click(cx.listener(|this, _, window, cx| {
                                    this.queue_follow_up(window, cx)
                                }))
                            }),
                    ),
            )
            .capture_action(
                cx.listener(|this, _: &MoveUp, window, cx| this.recall(true, window, cx)),
            )
            .capture_action(
                cx.listener(|this, _: &MoveDown, window, cx| this.recall(false, window, cx)),
            );
        Some(queue.gap(px(8.)).child(card))
    }
}
