use super::{BotState, ChatPane, Finished, Outbox};
use crate::{
    action::{Placement, Prompt, Receipt},
    session::Detail,
};
use desktop_ui::run;
use gpui::{Context, Entity, EventEmitter, Window};
use std::time::Duration;

const ECHO_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FollowUp {
    Reload,
    Live,
    Queue,
}

enum DeliveryUpdate {
    Queued { id: String },
    Check { id: String },
}
impl EventEmitter<DeliveryUpdate> for Outbox {}

impl ChatPane {
    pub(crate) fn confirm_messages(&self, cx: &mut Context<Self>) {
        if self.bot != BotState::Ordinary {
            self.confirm_bot_messages(cx);
            return;
        }
        let Some(server) = self.api.client.verified_server_id() else {
            return;
        };
        let state = self.outbox.read(cx);
        if self.api.client.is_runner()
            || state.entries.is_empty()
            || !state.active()
            || state.bot != BotState::Ordinary
            || !state.bound_to(server, &self.session_id)
        {
            return;
        }
        self.outbox.update(cx, |state, cx| {
            let transcript = self.transcript.read(cx);
            if state.entries.confirm_chat(|message| {
                transcript.chat_prompt_sequence(self.connection_id(), &self.session_id, message)
            }) {
                state.drain(cx);
            }
        });
    }
}

impl Outbox {
    pub(super) fn watch_receipts(
        outbox: &Entity<Self>,
        window: &mut Window,
        cx: &mut Context<ChatPane>,
    ) {
        cx.subscribe_in(
            outbox,
            window,
            |pane, outbox, event: &DeliveryUpdate, window, cx| {
                if !outbox.read(cx).active() {
                    return;
                }
                match event {
                    DeliveryUpdate::Queued { id } => {
                        if let Some(detail) = &pane.detail {
                            outbox.update(cx, |this, cx| this.check_queue(id, detail, cx));
                        }
                    }
                    DeliveryUpdate::Check { id } => {
                        if outbox.read(cx).entries.awaiting_echo(id) {
                            pane.transcript.update(cx, |view, cx| view.refresh(cx));
                            pane.refresh(window, cx);
                        }
                    }
                }
            },
        )
        .detach();
    }

    fn check_queue(&mut self, id: &str, detail: &Detail, cx: &mut Context<Self>) {
        if self.bot != BotState::Ordinary
            || !self.entries.awaiting_echo(id)
            || !detail.belongs_to(&self.api.session)
            || !self.reads.current(detail.read, detail.event_cursor)
        {
            return;
        }
        if self.entries.settle_queued(id, detail) {
            self.drain(cx);
        } else if self.queue_task.is_none() {
            self.load_queue(detail, cx);
        }
    }

    pub(super) fn live_mode(&mut self, prompt: &Prompt) -> Option<BotState> {
        if self.api.client.is_runner()
            || prompt.plan.is_some()
            || !self.bot.writable()
            || prompt.delivery.is_bot() != self.bot.conversation()
            || self.entries.request(&prompt.message_id)?.retrying
        {
            return None;
        }
        Some(self.bot)
    }

    pub(super) fn send(&mut self, prompt: Prompt, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let id = prompt.message_id.clone();
        let key = id.clone();
        let mode = self.live_mode(&prompt);
        let task = run(
            cx,
            async move { api.send(&prompt).await },
            move |this, result, cx| {
                if !this.active() {
                    return;
                }
                this.requests.remove(&id);
                let action = this.settle_receipt(&id, mode, result.map_err(|e| e.to_string()));
                if action != FollowUp::Reload && this.entries.awaiting_echo(&id) {
                    this.watch_echo(&id, cx);
                }
                match action {
                    FollowUp::Reload => cx.emit(Finished { error: None }),
                    FollowUp::Queue => cx.emit(DeliveryUpdate::Queued { id }),
                    FollowUp::Live => {}
                }
                this.drain(cx);
            },
        );
        self.requests.insert(key, task);
    }

    pub(super) fn settle_receipt(
        &mut self,
        id: &str,
        mode: Option<BotState>,
        result: Result<Receipt, String>,
    ) -> FollowUp {
        let verified = result
            .as_ref()
            .ok()
            .filter(|_| mode == Some(self.bot))
            .and_then(|receipt| receipt.verified_placement(&self.api.session, id));
        self.entries.finish(id, result);
        match verified {
            None => FollowUp::Reload,
            Some(Placement::Sent) => FollowUp::Live,
            Some(_) if self.bot.conversation() => FollowUp::Live,
            Some(_) => FollowUp::Queue,
        }
    }

    fn watch_echo(&mut self, id: &str, cx: &mut Context<Self>) {
        let bot = self.bot;
        let key = id.to_owned();
        let id = key.clone();
        let task = cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(ECHO_TIMEOUT).await;
            let _ = weak.update(cx, |this, cx| {
                this.echo_checks.remove(&id);
                if this.active() && this.bot == bot && this.entries.awaiting_echo(&id) {
                    cx.emit(DeliveryUpdate::Check { id });
                }
            });
        });
        self.echo_checks.insert(key, task);
    }
}
