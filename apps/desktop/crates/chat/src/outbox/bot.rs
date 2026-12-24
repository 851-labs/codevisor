use super::{Message, Notice, Outbox};
use crate::{BotState, ChatPane, action::Delivery};
use desktop_transcript::{BotAction, BotDelivery, BotPending};
use gpui::Context;
use std::time::{Duration, Instant};

const PROGRESS_DELAY: Duration = Duration::from_secs(1);

impl ChatPane {
    pub(crate) fn bot_action(&self, action: &BotAction, cx: &mut Context<Self>) {
        if self.bot != BotState::Active || !self.can_compose(cx) {
            return;
        }
        self.confirm_bot_messages(cx);
        match action {
            BotAction::Retry(id) => self.retry_message(id, cx),
            BotAction::Discard(id) => self.outbox.update(cx, |outbox, cx| outbox.discard(id, cx)),
            BotAction::CancelWaiting(id) => self
                .outbox
                .update(cx, |outbox, cx| outbox.cancel_waiting(id, cx)),
            BotAction::SendNow(_) => {}
        }
    }

    pub(crate) fn confirm_bot_messages(&self, cx: &mut Context<Self>) {
        if self.bot == BotState::Ordinary || self.outbox.read(cx).entries.is_empty() {
            return;
        }
        self.outbox.update(cx, |outbox, cx| {
            let transcript = self.transcript.read(cx);
            if outbox
                .entries
                .confirm_bot(|id| transcript.has_bot_message(id))
            {
                outbox.drain(cx);
            }
        });
    }

    pub(crate) fn sync_bot_outbox(&self, cx: &mut Context<Self>) {
        if self.bot == BotState::Ordinary {
            return;
        }
        let now = Instant::now();
        let entries = if self.bot == BotState::Active {
            let outbox = self.outbox.read(cx);
            let paused = outbox.paused();
            outbox
                .entries
                .messages()
                .filter_map(|message| message.bot_pending(now, paused))
                .collect()
        } else {
            Vec::new()
        };
        self.transcript
            .update(cx, |pane, cx| pane.sync_bot_outbox(entries, cx));
    }
}

impl Outbox {
    pub(super) fn schedule_progress(&mut self, cx: &mut Context<Self>) {
        self.progress.retain(|task| !task.is_ready());
        self.progress.push(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(PROGRESS_DELAY).await;
            let _ = weak.update(cx, |_, cx| cx.notify());
        }));
    }
}

impl Message<'_> {
    pub(super) fn bot_pending(self, now: Instant, paused: bool) -> Option<BotPending> {
        let Delivery::Bot { after_sequence } = self.delivery else {
            return None;
        };
        let delivery = match self.notice {
            Notice::Waiting if paused => Some(BotDelivery::WaitingForUpdate),
            Notice::Waiting | Notice::Sending(_) => self
                .attempted_at
                .filter(|start| now.saturating_duration_since(*start) >= PROGRESS_DELAY)
                .map(|_| BotDelivery::Sending),
            Notice::Failed(reason) => Some(BotDelivery::Failed(reason.into())),
            Notice::Accepted => None,
            Notice::WaitingOnTool => return None,
        };
        Some(BotPending {
            id: self.id.into(),
            text: self.text.into(),
            attachments: self.attachments.iter().map(Into::into).collect(),
            sent_at: self.submitted_at,
            after_sequence,
            delivery,
        })
    }
}
