use super::{
    ChatPane,
    action::{Delivery, Prompt},
    session::Detail,
    submission::Busy,
};
use desktop_transcript::{RetryTurn, TranscriptPane};
use gpui::{App, Context, Entity, Window};

impl ChatPane {
    pub(super) fn wire_retry(
        transcript: &Entity<TranscriptPane>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(transcript, window, Self::retry).detach();
        cx.observe_self(|pane, cx| {
            let available = pane.retryable_turn(cx).is_some();
            pane.transcript
                .update(cx, |view, cx| view.set_retry_enabled(available, cx));
        })
        .detach();
    }

    fn retryable_turn(&self, cx: &App) -> Option<&str> {
        if !self.can_compose(cx)
            || self.bot.conversation()
            || self.busy.is_some()
            || self.question.is_some()
            || self.load_error.is_some()
            || !self.outbox.read(cx).entries.is_empty()
        {
            return None;
        }
        self.detail
            .as_ref()?
            .retry_candidate(self.retried.as_deref())
    }

    fn retry(
        &mut self,
        _: &Entity<TranscriptPane>,
        turn: &RetryTurn,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.retryable_turn(cx) != Some(turn.assistant_id.as_str()) {
            self.refresh(window, cx);
            cx.notify();
            return;
        }
        let prompt = Prompt::retry(turn);
        let assistant = turn.assistant_id.clone();
        let api = self.api.clone();
        self.busy = Some(Busy::Other);
        self.error = None;
        let task = desktop_ui::run_in(
            window,
            cx,
            async move { api.send(&prompt).await },
            move |pane, result, window, cx| {
                pane.busy = None;
                match result {
                    Ok(_) => {
                        pane.retried = Some(assistant);
                        pane.changed(window, cx);
                    }
                    Err(error) => {
                        pane.error = Some(error.to_string());
                        pane.refresh(window, cx);
                    }
                }
            },
        );
        self.track_action(task, cx);
        cx.notify();
    }
}

impl Detail {
    fn retry_candidate(&self, retried: Option<&str>) -> Option<&str> {
        if self.running()
            || self.update_gate.is_some()
            || self.approvals().is_some()
            || !self.prompt_queue.is_empty()
        {
            return None;
        }
        self.last_assistant().filter(|id| Some(*id) != retried)
    }
}

impl Prompt {
    fn retry(turn: &RetryTurn) -> Self {
        let attachments = turn.attachments.iter().cloned().map(Into::into).collect();
        let mut prompt = Self::new(turn.text.clone(), attachments, Delivery::Steer);
        prompt.message_id.clone_from(&turn.message_id);
        prompt
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn retry_keeps_the_original_message_and_attachments_but_uses_a_new_action() {
        let turn = RetryTurn {
            assistant_id: "failure".into(),
            message_id: "original".into(),
            text: "my prompt".into(),
            attachments: vec![desktop_transcript::Attachment {
                file_id: "file".into(),
                name: "demo.png".into(),
                mime_type: "image/png".into(),
                size_bytes: 42,
                kind: "image".into(),
            }],
        };
        let one = serde_json::to_value(Prompt::retry(&turn)).unwrap();
        let two = serde_json::to_value(Prompt::retry(&turn)).unwrap();
        assert_ne!(one["clientActionId"], two["clientActionId"]);
        assert_eq!(one["messageId"], "original");
        assert_eq!(one["text"], "my prompt");
        assert_eq!(one["attachments"][0]["fileId"], "file");
        assert_eq!(one["attachments"][0]["sizeBytes"], 42);
    }

    #[test]
    fn retry_disappears_on_a_new_prompt_or_pending_work_and_cannot_double_send() {
        let mut raw = json!({
            "session": {"id": "chat"}, "eventCursor": 4, "promptQueue": [],
            "items": [{"role":"assistant", "id":"failed"}]
        });
        let candidate = |v, retried| {
            serde_json::from_value::<Detail>(v)
                .unwrap()
                .retry_candidate(retried)
                .map(str::to_owned)
        };
        assert_eq!(candidate(raw.clone(), None).as_deref(), Some("failed"));
        assert!(candidate(raw.clone(), Some("failed")).is_none());
        raw["session"]["sidebarState"] = json!("inProgress");
        assert!(candidate(raw.clone(), None).is_none());
        raw["session"]["sidebarState"] = json!("errored");
        raw["items"]
            .as_array_mut()
            .unwrap()
            .push(json!({"role":"user", "id":"new"}));
        assert!(candidate(raw, None).is_none());
    }
}
