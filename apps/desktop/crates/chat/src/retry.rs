use super::{
    ChatPane,
    action::{Action, Delivery, Prompt},
    session::Detail,
    submission::{Busy, validate_runner_message},
};
use desktop_transcript::{CancelAutoResume, RetryTurn, TranscriptPane};
use gpui::{App, Context, Entity, Window};

impl ChatPane {
    pub(super) fn wire_retry(
        transcript: &Entity<TranscriptPane>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(transcript, window, Self::retry).detach();
        cx.subscribe_in(transcript, window, Self::cancel_resume)
            .detach();
        cx.observe_self(Self::sync_retry).detach();
        cx.observe(transcript, |pane, _, cx| pane.sync_retry(cx))
            .detach();
    }

    fn sync_retry(&mut self, cx: &mut Context<Self>) {
        let available = self.retryable_turn(cx).is_some();
        let cancel = self.resume_target(cx);
        self.transcript.update(cx, |view, cx| {
            view.set_retry_enabled(available, cx);
            view.set_cancel_auto_resume(cancel, cx);
        });
    }

    fn resume_target(&self, cx: &App) -> Option<CancelAutoResume> {
        if self.busy.is_some()
            || self.load_error.is_some()
            || !self.can_compose(cx)
            || self.api.client.is_runner()
        {
            return None;
        }
        let detail = self.detail.as_ref()?;
        if self.api.client.verified_server_id() != Some(detail.session.server_id.as_str())
            || !detail.belongs_to(&self.session_id)
        {
            return None;
        }
        detail.resume_target()
    }

    fn cancel_resume(
        &mut self,
        source: &Entity<TranscriptPane>,
        target: &CancelAutoResume,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if source == &self.transcript && self.resume_target(cx).as_ref() == Some(target) {
            self.execute(Action::CancelResume(target.clone()), window, cx);
        }
    }

    fn retryable_turn<'a>(&self, cx: &'a App) -> Option<&'a str> {
        if !self.can_compose(cx)
            || self.bot.conversation()
            || self.busy.is_some()
            || self.question.is_some()
            || self.load_error.is_some()
            || !self.outbox.read(cx).entries.is_empty()
            || self.outbox.read(cx).paused()
        {
            return None;
        }
        let detail = self.detail.as_ref()?;
        let assistant = self
            .transcript
            .read(cx)
            .retry_assistant_id(detail.last_assistant(), detail.next_sequence())?;
        detail
            .can_retry(assistant, self.retried.as_deref())
            .then_some(assistant)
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
        let prompt = match Prompt::retry(turn, self.api.client.is_runner()) {
            Ok(prompt) => prompt,
            Err(message) => {
                self.error = Some(message.into());
                cx.notify();
                return;
            }
        };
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
    fn can_retry(&self, assistant: &str, retried: Option<&str>) -> bool {
        Some(assistant) != retried
            && !self.running()
            && self.update_gate.is_none()
            && self.auto_resume.is_none()
            && self.approvals().is_none()
            && self.prompt_queue.is_empty()
    }
}

impl Prompt {
    fn retry(turn: &RetryTurn, runner: bool) -> Result<Self, &'static str> {
        if runner {
            validate_runner_message(&turn.text, !turn.attachments.is_empty())?;
            return Ok(Self::new(turn.text.clone(), Vec::new(), Delivery::Queue));
        }
        let attachments = turn.attachments.iter().cloned().map(Into::into).collect();
        let mut prompt = Self::new(turn.text.clone(), attachments, Delivery::Steer);
        prompt.message_id.clone_from(&turn.message_id);
        Ok(prompt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cancellation_revalidates_the_original_turn_and_schedule() {
        let raw = json!({"session":{"id":"chat"},"eventCursor":4,"promptQueue":[],
            "items":[{"role":"assistant","id":"limit","sessionId":"chat"}],
            "autoResume":{"resumesAt":"2026-12-25T00:00:00Z"}});
        let detail: Detail = serde_json::from_value(raw.clone()).unwrap();
        let target = detail.resume_target().unwrap();
        assert!(detail.matches_resume(&target));
        let mut scheduled = raw.clone();
        scheduled["autoResume"]["state"] = json!("scheduled");
        let scheduled: Detail = serde_json::from_value(scheduled).unwrap();
        assert!(scheduled.matches_resume(&target));
        for edit in [
            json!({"autoResume":null}),
            json!({"autoResume":{"state":"failed"}}),
            json!({"autoResume":{"state":"resuming"}}),
            json!({"autoResume":{"resumesAt":"2026-12-26T00:00:00Z"}}),
            json!({"session":{"id":"chat","sidebarState":"inProgress"}}),
            json!({"items":[{"role":"assistant","id":"new"}]}),
            json!({"items":[{"role":"assistant","id":"limit","sessionId":"other"}]}),
            json!({"items":[{"role":"assistant","id":"limit"},{"role":"user","id":"new"}]}),
            json!({"items":[{"role":"assistant","id":"limit","isGenerating":true}]}),
        ] {
            let mut changed = raw.clone();
            changed
                .as_object_mut()
                .unwrap()
                .extend(edit.as_object().unwrap().clone());
            let changed: Detail = serde_json::from_value(changed).unwrap();
            assert!(!changed.matches_resume(&target), "{edit}");
        }
    }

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
        let one = serde_json::to_value(Prompt::retry(&turn, false).unwrap()).unwrap();
        let two = serde_json::to_value(Prompt::retry(&turn, false).unwrap()).unwrap();
        assert_ne!(one["clientActionId"], two["clientActionId"]);
        assert_eq!(one["messageId"], "original");
        assert_eq!(one["text"], "my prompt");
        assert_eq!(one["attachments"][0]["fileId"], "file");
        assert_eq!(one["attachments"][0]["sizeBytes"], 42);
        assert!(Prompt::retry(&turn, true).is_err());
    }

    #[test]
    fn a_runner_retries_the_exact_text_under_a_new_message_id_without_steering() {
        let turn = RetryTurn {
            assistant_id: "failure".into(),
            message_id: "already-delivered".into(),
            text: "  Keep this\n🐚  ".into(),
            attachments: Vec::new(),
        };
        let retry = Prompt::retry(&turn, true).unwrap();
        assert_ne!(retry.message_id, turn.message_id);
        let body = serde_json::to_value(retry).unwrap();
        assert_eq!(body["text"], "  Keep this\n🐚  ");
        assert_eq!(body["delivery"], "queue");
        assert!(body.get("attachments").is_none());
    }

    #[test]
    fn retry_waits_for_pending_work_and_cannot_double_send() {
        let raw = json!({
            "session": {"id": "chat"}, "eventCursor": 4, "promptQueue": [],
            "items": [{"role":"assistant", "id":"failed"}]
        });
        let detail: Detail = serde_json::from_value(raw.clone()).unwrap();
        assert!(detail.can_retry("failed", Some("older")));
        assert!(!detail.can_retry("failed", Some("failed")));

        for changes in [
            json!({"session":{"id":"chat","sidebarState":"inProgress"}}),
            json!({"promptQueue":[{"id":"new","text":"More work"}]}),
            json!({"autoResume":{"state":"scheduled"}}),
            json!({"updateGate":{"harnessName":"Codex"}}),
        ] {
            let mut pending = raw.clone();
            pending
                .as_object_mut()
                .unwrap()
                .extend(changes.as_object().unwrap().clone());
            let detail: Detail = serde_json::from_value(pending).unwrap();
            assert!(!detail.can_retry("failed", None), "{changes}");
        }
    }
}
