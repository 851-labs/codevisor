use desktop_transcript::QuotedPrompt;
use desktop_ui::{icon, row};
use gpui::{Context, Div, Render, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

use crate::{
    ChatPane,
    action::{Action, Delivery},
    controls::{self, tool},
    outbox::{Message, Notice},
    retention::SessionKey,
    session::Queued,
};

#[derive(Clone)]
struct Drag {
    session: SessionKey,
    id: String,
    title: String,
}
impl Render for Drag {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        controls::surface(cx)
            .w(px(275.))
            .p(px(8.))
            .truncate()
            .child(self.title.clone())
    }
}

impl ChatPane {
    pub(crate) fn queue_panel(&self, cx: &mut Context<Self>) -> Option<Div> {
        if self.bot != crate::BotState::Ordinary {
            return None;
        }
        let detail = self.detail.as_ref();
        let entries = &self.outbox.read(cx).entries;
        let remote = detail
            .into_iter()
            .flat_map(|detail| detail.queue())
            .filter(|item| !entries.shows_in_transcript(item));
        let mut local = entries
            .messages()
            .filter(|entry| {
                entry.delivery == Delivery::Queue
                    && detail.is_none_or(|detail| !detail.received(entry.id))
            })
            .peekable();
        if remote.clone().next().is_none() && local.peek().is_none() {
            return None;
        }
        let rows = queue_rows("Queued messages")
            .children(remote.enumerate().map(|(i, q)| {
                crate::quotes::copyable(self.queued(i, q, cx), q.text.clone().into())
            }))
            .children(local.map(|entry| {
                let text = entry.text.to_owned().into();
                crate::quotes::copyable(self.outgoing(entry, cx), text)
            }));
        Some(queue_surface(rows, cx))
    }

    fn queued(&self, index: usize, item: &Queued, cx: &Context<Self>) -> gpui::Stateful<gpui::Div> {
        let editing = self.draft.queue_id() == Some(&item.id);
        let hover = cx.theme().foreground.opacity(0.06);
        let id = item.id.clone();
        let delete = id.clone();
        let send = id.clone();
        let edit = id.clone();
        let runner = self.api.client.is_runner();
        let send_label = if runner
            && (self.question.is_some()
                || self
                    .detail
                    .as_ref()
                    .is_some_and(|d| d.running() || d.waiting_for_user()))
        {
            "Send Next"
        } else {
            "Send Now"
        };
        let title = preview(&item.text);
        let drag = Drag {
            session: SessionKey::new(&self.api),
            id: id.clone(),
            title: match item.sender() {
                Some(name) => format!("via {name} · {title}"),
                None => title.clone(),
            },
        };
        let content = row()
            .id(("edit", index))
            .role(gpui::Role::Button)
            .aria_label(format!("Edit queued message: {}", drag.title))
            .aria_selected(editing)
            .tooltip(|w, cx| Tooltip::new("Edit").build(w, cx))
            .gap(px(8.))
            .flex_1()
            .min_w_0()
            .cursor_pointer()
            .child(icon(IconName::ListEnd, 14.))
            .child(div().flex_1().min_w_0().truncate().child(title))
            .when_some(item.sender(), |s, name| {
                s.child(
                    div()
                        .max_w(gpui::relative(0.35))
                        .truncate()
                        .text_size(px(11.))
                        .text_color(cx.theme().muted_foreground)
                        .child(format!("via {name}")),
                )
            })
            .when(!item.attachments.is_empty(), |s| {
                s.child(count(item.attachments.len()))
            })
            .on_click(cx.listener(move |this, _, w, cx| this.edit_queued(&edit, w, cx)));
        row()
            .id(("queue", index))
            .w_full()
            .h(px(32.))
            .flex_none()
            .pl(px(6.))
            .pr(px(3.))
            .rounded(px(12.))
            .text_color(cx.theme().muted_foreground)
            .hover(move |s| s.bg(hover))
            .when(editing, |s| {
                s.bg(cx.theme().accent)
                    .text_color(cx.theme().accent_foreground)
            })
            .on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone()))
            .drag_over::<Drag>(|s, _, _, cx| s.bg(cx.theme().primary.opacity(0.14)))
            .on_drop(cx.listener(move |this, drag: &Drag, w, cx| {
                if drag.session == SessionKey::new(&this.api)
                    && let Some(ids) = this.detail.as_ref().and_then(|d| d.reorder(&drag.id, &id))
                {
                    this.execute(Action::Reorder(ids), w, cx);
                }
            }))
            .child(content)
            .when(
                item.can_prioritize(runner, self.configuration.steering)
                    && !editing
                    && !self.outbox.read(cx).paused(),
                |s| {
                    s.child(
                        tool(("now", index), IconName::CornerRightUp, send_label, cx).on_click(
                            cx.listener(move |this, _, w, cx| {
                                this.execute(Action::SendNow(send.clone()), w, cx)
                            }),
                        ),
                    )
                },
            )
            .child(
                tool(("remove", index), IconName::Trash, "Remove", cx).on_click(cx.listener(
                    move |this, _, w, cx| this.execute(Action::Remove(delete.clone()), w, cx),
                )),
            )
    }

    fn outgoing(&self, entry: Message<'_>, cx: &Context<Self>) -> gpui::Stateful<Div> {
        let title = desktop_ui::column()
            .flex_1()
            .min_w_0()
            .gap(px(1.))
            .child(div().truncate().child(preview(entry.text)))
            .when(matches!(entry.notice, Notice::Failed(_)), |title| {
                title.child(
                    div()
                        .text_size(px(11.))
                        .text_color(cx.theme().danger)
                        .child("Not Delivered"),
                )
            });
        let line = outgoing_row(format!("pending-{}", entry.id), entry.notice, cx)
            .child(title)
            .when(entry.file_count > 0, |s| {
                let target = (!self.api.client.is_runner())
                    .then(|| (0..entry.file_count).find_map(|i| entry.pending_file(i, cx)?.target))
                    .flatten();
                let badge =
                    count(entry.file_count)
                        .id("files")
                        .when_some(target, |badge, target| {
                            badge
                                .role(gpui::Role::Button)
                                .aria_label("Open attachments")
                                .cursor_pointer()
                                .on_click(cx.listener(move |pane, _, window, cx| {
                                    target.open(pane, window, cx)
                                }))
                        });
                s.child(badge)
            });
        if matches!(entry.notice, Notice::Waiting) && self.outbox.read(cx).paused() {
            return line.child(self.cancel_waiting(entry.id, cx));
        }
        let Notice::Failed(error) = entry.notice else {
            return line;
        };
        let can_retry = entry.can_retry(self.api.client.is_runner());
        let help = if can_retry {
            error
        } else {
            crate::upload::RUNNER_ATTACHMENTS_UNAVAILABLE
        }
        .to_owned();
        let id = entry.id.to_owned();
        let retry = id.clone();
        line.tooltip(move |w, cx| Tooltip::new(help.clone()).build(w, cx))
            .when(can_retry, |line| {
                line.child(
                    tool("retry", IconName::RefreshCw, "Try Again", cx).on_click(
                        cx.listener(move |this, _, _, cx| this.retry_message(&retry, cx)),
                    ),
                )
            })
            .child(
                tool("discard", IconName::Trash, "Delete", cx).on_click(cx.listener(
                    move |this, _, _, cx| {
                        this.outbox.update(cx, |outbox, cx| outbox.discard(&id, cx));
                        cx.notify();
                    },
                )),
            )
    }

    pub(crate) fn cancel_waiting(&self, id: &str, cx: &Context<Self>) -> gpui::Stateful<Div> {
        let id = id.to_owned();
        tool("cancel-waiting", IconName::X, "Cancel Send", cx).on_click(cx.listener(
            move |this, _, _, cx| {
                if this.can_compose(cx) {
                    this.outbox
                        .update(cx, |outbox, cx| outbox.cancel_waiting(&id, cx));
                }
            },
        ))
    }

    pub(crate) fn retry_message(&self, id: &str, cx: &mut Context<Self>) {
        if !self.can_compose(cx) {
            return;
        }
        self.outbox.update(cx, |outbox, cx| outbox.retry(id, cx));
    }
}

pub fn queue_rows(label: &'static str) -> gpui::Stateful<Div> {
    desktop_ui::column()
        .id("queued")
        .aria_label(label)
        .max_h(px(220.))
        .overflow_y_scroll()
}

pub fn queue_surface(rows: gpui::Stateful<Div>, cx: &gpui::App) -> Div {
    controls::surface(cx)
        .p(px(6.))
        .text_size(px(12.))
        .child(rows)
}

fn outgoing_row(id: String, notice: Notice<'_>, cx: &gpui::App) -> gpui::Stateful<Div> {
    row()
        .id(id)
        .min_w_0()
        .min_h(px(32.))
        .flex_none()
        .pl(px(6.))
        .pr(px(3.))
        .py(px(3.))
        .gap(px(8.))
        .text_color(cx.theme().muted_foreground)
        .child(outgoing_status(notice, cx))
}

pub fn opening_row(message: &crate::OpeningMessage, cx: &gpui::App) -> gpui::Stateful<Div> {
    let title = message.links.restore(message.text.clone());
    let preview = title
        .text()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    outgoing_row(format!("pending-{}", message.id()), Notice::Waiting, cx)
        .child(div().flex_1().min_w_0().truncate().child(preview))
        .when(!message.files.is_empty(), |row| {
            row.child(count(message.files.len()))
        })
}

fn outgoing_status(notice: Notice<'_>, cx: &gpui::App) -> gpui::Stateful<Div> {
    let status = row()
        .id("delivery-status")
        .w(px(14.))
        .flex_none()
        .justify_center();
    match notice {
        Notice::Failed(_) => status
            .aria_label("Not Delivered")
            .child(icon(IconName::CircleAlert, 14.).text_color(cx.theme().danger)),
        Notice::Sending(_) => status
            .aria_label("Sending")
            .child(controls::spinner().w(px(14.))),
        Notice::Waiting | Notice::Accepted | Notice::WaitingOnTool => status
            .aria_label("Waiting to queue")
            .child(icon(IconName::Clock, 14.)),
    }
}

fn count(n: usize) -> Div {
    row()
        .gap(px(2.))
        .child(icon(IconName::Paperclip, 11.))
        .child(n.to_string())
}

fn preview(text: &str) -> String {
    let displayed = text
        .contains("<codevisor-quote ")
        .then(|| QuotedPrompt::displayed(text));
    displayed
        .as_deref()
        .unwrap_or(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Detail;
    use serde_json::json;

    #[test]
    fn queued_message_previews_use_readable_excerpts_without_changing_plain_prompts() {
        let source =
            "<codevisor-quote role=\"assistant\" message=\"1\">this\nline</codevisor-quote> please";
        assert_eq!(preview(source), "“this line” please");
        assert_eq!(
            preview("  \"this\"\nline   please "),
            "\"this\" line please"
        );
        assert_eq!(
            preview("<codevisor-quote incomplete"),
            "<codevisor-quote incomplete"
        );
    }

    #[test]
    fn a_runner_prioritizes_only_the_exact_text_item_even_without_steering() {
        let mut detail: Detail = serde_json::from_value(json!({
            "session":{"id":"chat"}, "eventCursor":5,
            "promptQueue":[
                {"sessionId":"chat", "id":"a", "text":"text"},
                {"sessionId":"chat", "id":"A", "text":"file", "attachments":[
                    {"fileId":"f", "name":"a.txt", "mimeType":"text/plain", "kind":"file", "sizeBytes":1}
                ]}
            ]
        })).unwrap();
        detail.runner = true;
        let items = &detail.prompt_queue;
        Queued::validate(items, "chat", true).unwrap();
        assert!(items[0].can_prioritize(true, false));
        assert!(!items[1].can_prioritize(true, true));
        assert!(!items[0].can_prioritize(false, false));
        assert!(items[1].can_prioritize(false, true));
        assert!(Queued::runner_priority(items, "a").is_ok());
        assert!(Queued::runner_priority(items, "A").is_err());
        assert!(Queued::runner_priority(&items[1..], "a").is_err());
        assert_eq!(detail.reorder("A", "a").unwrap(), ["A", "a"]);
        let duplicate = [items[0].clone(), items[0].clone()];
        assert!(Queued::validate(&duplicate, "chat", true).is_err());
        assert!(Queued::validate(&duplicate, "chat", false).is_ok());
    }
}
