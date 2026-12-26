use super::{Launcher, handoff::Handoff};
use crate::controls::{pill, tool};
use desktop_chat::composer;
use desktop_transcript::QuotedPrompt;
use desktop_ui::{Spinner, column, row};
use gpui::{Context, Div, Role, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable};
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
        let handoff = self.following.as_ref().map(|next| &next.handoff);
        let delivered = matches!(handoff, Some(Handoff::Paused { .. }));
        let review = self.review_checkout(cx);
        let status = if delivered {
            "First message sent"
        } else if matches!(handoff, Some(Handoff::Applying)) {
            "Applying follow-up settings…"
        } else if self.preparing_opening() {
            "Preparing attachments…"
        } else if review {
            "Review project setup"
        } else if self.draft.target.missing().is_some() {
            "Setting up project…"
        } else if self.draft.goal {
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
                            .map(|file| file.label())
                            .chain(self.attachments.opening_names())
                            .map(|name| div().text_xs().truncate().child(name.to_owned())),
                    ),
            )
            .child(
                row()
                    .gap(px(6.))
                    .text_xs()
                    .id("opening-status")
                    .role(Role::Status)
                    .aria_label(status)
                    .text_color(cx.theme().muted_foreground)
                    .when(!delivered && !review, |d| d.child(Spinner::new().small()))
                    .child(status)
                    .when_some(self.attachments.opening, |row, id| {
                        row.child(
                            tool("cancel-opening", "Cancel send", IconName::X, cx).on_click(
                                cx.listener(move |this, _, window, cx| {
                                    this.cancel_opening(id, window, cx)
                                }),
                            ),
                        )
                    }),
            )
    }

    pub(in crate::launch) fn following_view(&self, cx: &mut Context<Self>) -> Option<Div> {
        let writing = self.following_active();
        let next = self.following.as_ref()?;
        let pending = &self.draft.next;
        if !writing && pending.is_empty() {
            return None;
        }
        match &next.handoff {
            Handoff::Applying => return None,
            Handoff::Paused { reason, .. } => {
                let queued = !pending.queued.is_empty();
                let retry = if queued {
                    "Retry settings and send"
                } else {
                    "Retry settings"
                };
                let open = if queued {
                    "Open chat without sending"
                } else {
                    "Open chat"
                };
                return Some(
                    column()
                        .gap(px(8.))
                        .text_sm()
                        .child(
                            div()
                                .id("pending-setting-error")
                                .role(Role::Status)
                                .aria_label(reason.clone())
                                .child(reason.clone()),
                        )
                        .when(queued, |d| {
                            d.child(
                                div()
                                    .text_xs()
                                    .text_color(cx.theme().muted_foreground)
                                    .child(match pending.queued.len() {
                                        1 => "Your follow-up hasn’t been sent.".to_owned(),
                                        n => format!("Your {n} follow-ups haven’t been sent."),
                                    }),
                            )
                        })
                        .child(
                            row()
                                .gap(px(8.))
                                .flex_wrap()
                                .child(
                                    pill("retry-next-settings", retry, cx)
                                        .child(retry)
                                        .on_click(cx.listener(|this, _, w, cx| {
                                            this.resume_follow_ups(true, w, cx)
                                        })),
                                )
                                .child(pill("skip-next-settings", open, cx).child(open).on_click(
                                    cx.listener(|this, _, w, cx| {
                                        this.resume_follow_ups(false, w, cx)
                                    }),
                                )),
                        ),
                );
            }
            Handoff::Editing => {}
        }
        let label = if writing {
            "Queued after the first message"
        } else {
            "Waiting for the first message to send"
        };
        let queue = column()
            .min_w_0()
            .gap(px(4.))
            .when(
                (pending.settings.is_some() || pending.goal)
                    && (!writing
                        || self
                            .next_selection()
                            .is_none_or(|s| !s.pending() && !s.ready())),
                |queue| {
                    queue.child(
                        row()
                            .min_w_0()
                            .gap(px(6.))
                            .text_xs()
                            .child(if writing {
                                "Couldn’t load the follow-up settings."
                            } else if pending.goal {
                                "Draft goal"
                            } else {
                                "Follow-up settings saved"
                            })
                            .child(
                                tool(
                                    "clear-next-settings",
                                    "Clear follow-up settings",
                                    IconName::X,
                                    cx,
                                )
                                .on_click(
                                    cx.listener(|this, _, _, cx| this.clear_next_settings(cx)),
                                ),
                            ),
                    )
                },
            )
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
                        div().flex_1().min_w_0().truncate().child(
                            message
                                .files
                                .iter()
                                .map(|file| file.label().to_owned())
                                .chain((!message.text.is_empty()).then(|| summary(&message.text)))
                                .collect::<Vec<_>>()
                                .join(" · "),
                        ),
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
                                let Some(index) =
                                    this.draft.next.queued.iter().position(|m| m.id() == id)
                                else {
                                    return;
                                };
                                let removed = this.draft.next.queued.remove(index);
                                if let Some(next) = this.following.as_mut() {
                                    next.history = Default::default();
                                }
                                this.save_draft(cx);
                                super::super::discard_staged(&this.draft.store, removed.files);
                                this.focus(window, cx);
                                cx.notify();
                            },
                        )),
                    )
            }));
        if !writing {
            return Some(
                queue
                    .children(pending.files.iter().enumerate().map(|(index, file)| {
                        let expected = file.clone();
                        row()
                            .gap(px(6.))
                            .text_sm()
                            .min_w_0()
                            .child(div().text_color(cx.theme().muted_foreground).child("Draft"))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .child(file.label().to_owned()),
                            )
                            .when(!self.readonly(), |d| {
                                d.child(
                                    tool(
                                        ("discard-draft-file", index),
                                        "Remove follow-up attachment",
                                        IconName::X,
                                        cx,
                                    )
                                    .on_click(cx.listener(
                                        move |this, _, w, cx| {
                                            if !this.readonly()
                                                && this.draft.next.files.get(index)
                                                    == Some(&expected)
                                            {
                                                let file = this.draft.next.files.remove(index);
                                                this.attachments.forget_preview(&file, cx);
                                                this.save_draft(cx);
                                                super::super::discard_staged(
                                                    &this.draft.store,
                                                    vec![file],
                                                );
                                                this.focus(w, cx);
                                                cx.notify();
                                            }
                                        },
                                    )),
                                )
                            })
                    }))
                    .when(!pending.text.is_empty(), |d| {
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
                    }),
            );
        }
        let editor = next.editor.clone();
        let field = composer::editor(&editor, cx).readonly(!self.writing_follow_up());
        let owner = cx.weak_entity();
        #[cfg(target_os = "linux")]
        let clipboard = self.clipboard(cx);
        #[cfg(not(target_os = "linux"))]
        let clipboard = composer::quote_clipboard(&editor);
        let enabled = if self.show_commands() {
            !self.loading_commands()
        } else {
            self.can_queue(cx)
        };
        let hint = if pending.goal {
            "Finish setting this goal when the chat opens."
        } else if pending.settings.is_some() {
            "Changes apply to the chat after the first message is sent."
        } else {
            self.runner_destination()
                .then(|| desktop_chat::validate_runner_message(&pending.text, false).err())
                .flatten()
                .filter(|_| !pending.text.trim().is_empty())
                .unwrap_or("Follow-ups will queue after the first message.")
        };
        let controls = row()
            .min_w_0()
            .gap(px(8.))
            .text_size(px(12.))
            .when(self.supports_files(), |d| d.child(self.attach_button(cx)));
        let card = desktop_chat::composer_surface(cx)
            .relative()
            .p(px(desktop_ui::dimensions(cx).composer_padding))
            .gap(px(desktop_ui::dimensions(cx).composer_gap))
            .when(self.has_thumbnails(), |d| d.child(self.thumbnails(cx)))
            .child(
                clipboard
                    .mx(px(-4.))
                    .py(px(6.))
                    .max_h(px(190.))
                    .child(field.on_paste(move |item, window, cx| {
                        owner
                            .update(cx, |this, cx| {
                                !this.writing_follow_up()
                                    || this.paste(item, cx)
                                    || composer::paste_quote(&editor, item, window, cx)
                            })
                            .unwrap_or(true)
                    })),
            )
            .child(
                self.model_bar(controls, cx).child(div().flex_1()).child(
                    composer::send_button(enabled, cx)
                        .aria_label("Queue follow-up")
                        .when(enabled, |d| {
                            d.on_click(
                                cx.listener(|this, _, window, cx| this.queue_follow_up(window, cx)),
                            )
                        }),
                ),
            )
            .when(self.show_commands(), |card| card.child(self.popup(cx)));
        Some(
            queue.gap(px(8.)).child(self.bindings(card, cx)).child(
                div()
                    .text_xs()
                    .text_color(cx.theme().muted_foreground)
                    .child(hint),
            ),
        )
    }
}
