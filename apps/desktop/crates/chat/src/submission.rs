mod plan;

use desktop_transcript::AppAttribution;
use desktop_ui::run_in;
use gpui::{App, Context, Window};

use crate::{
    ChatEvent, ChatPane,
    action::{Action, Delivery, Effect, Prompt},
    attachments::Transfer,
    config::Pick,
    model_change::AppliedModel,
    model_picker::{Model, ModelPreferences},
    session::{Attachment, Detail},
    upload::RUNNER_ATTACHMENTS_UNAVAILABLE,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Busy {
    Answer,
    Stop,
    Save,
    Uploading,
    Configure,
    Other,
}

pub(crate) enum PromptSource {
    Draft,
    Command,
}

pub fn validate_runner_message(text: &str, has_files: bool) -> Result<(), &'static str> {
    const MAX_UNITS: usize = 1_000_000;
    if has_files {
        return Err(RUNNER_ATTACHMENTS_UNAVAILABLE);
    }
    if text
        .trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
        .is_empty()
    {
        return Err("Enter a message to send.");
    }
    if text.len() > MAX_UNITS && text.encode_utf16().count() > MAX_UNITS {
        return Err("This runner accepts up to 1,000,000 characters per message.");
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
enum QueueSave {
    Waiting,
    Failed,
    Update(Vec<Attachment>),
    SourceChanged,
    Requeue,
}

impl QueueSave {
    fn prepare<'a>(
        id: &str,
        source: Option<&AppAttribution>,
        detail: &Detail,
        files: impl Iterator<Item = &'a Transfer>,
    ) -> Self {
        let item = detail.queue().find(|item| item.id == id);
        if (detail.runner && item.is_none())
            || source != item.and_then(|item| item.attribution.as_ref())
        {
            return Self::SourceChanged;
        }
        let mut ready = Vec::new();
        let mut pending = false;
        for file in files {
            match file {
                Transfer::Failed(_) => return Self::Failed,
                Transfer::Uploading | Transfer::Staged => pending = true,
                Transfer::Ready(file) => ready.push(file.clone()),
            }
        }
        if pending {
            return Self::Waiting;
        }
        if item.is_some() {
            Self::Update(ready)
        } else {
            Self::Requeue
        }
    }
}

impl ChatPane {
    pub(crate) fn has_draft(&self, cx: &App) -> bool {
        self.editor
            .read(cx)
            .text()
            .chars()
            .any(|c| !c.is_whitespace())
            || (!self.draft.goal() && !self.files.is_empty())
    }
    pub(crate) fn saving(&self) -> bool {
        matches!(self.busy, Some(Busy::Save | Busy::Uploading))
    }

    pub(crate) fn enabled(&self, cx: &App) -> bool {
        if !self.can_compose(cx)
            || self.busy.is_some()
            || self.scope.is_none()
            || self.draft_notice().is_some()
            || !self.has_draft(cx)
        {
            return false;
        }
        if self.draft.queue_id().is_some() {
            return !self.bot.conversation();
        }
        !self.loading_commands()
            && (!self.draft.goal() || !self.outbox.read(cx).paused())
            && self.detail.as_ref().is_some_and(|d| {
                d.update_gate.is_none() && !self.configuration.requires_selection(d)
            })
            && (self.draft.goal() || self.files.iter().all(|f| f.read(cx).error().is_none()))
    }

    fn draft_text(&mut self, cx: &mut Context<Self>) -> Option<String> {
        let text = crate::quotes::prompt(self.editor.read(cx))
            .trim()
            .to_owned();
        if self.api.client.is_runner()
            && let Err(message) = validate_runner_message(&text, !self.files.is_empty())
        {
            self.error = Some(message.into());
            cx.notify();
            return None;
        }
        Some(text)
    }

    pub(crate) fn save_queue_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_compose(cx)
            || self.bot.conversation()
            || !matches!(self.busy, None | Some(Busy::Uploading))
            || self.draft_notice().is_some()
            || !self.has_draft(cx)
            || self.editor.read(cx).is_composing()
        {
            return;
        }
        let Some(text) = self.draft_text(cx) else {
            return;
        };
        let (Some(id), Some(detail)) = (self.draft.queue_id(), self.detail.as_ref()) else {
            return;
        };
        self.menu.close();
        let files = self.files.iter().map(|file| &file.read(cx).state);
        let save = QueueSave::prepare(id, self.draft.queue_attribution(), detail, files);
        self.busy = None;
        match save {
            QueueSave::Waiting => self.busy = Some(Busy::Uploading),
            QueueSave::SourceChanged => {
                self.error = Some("That queued message is no longer available. Cancel editing to return to your draft.".into());
            }
            QueueSave::Failed => {
                self.error = Some(
                    "An attachment failed to upload. Retry or remove it, then send again.".into(),
                )
            }
            QueueSave::Update(attachments) => {
                self.execute(
                    Action::Update {
                        id: id.to_owned(),
                        text,
                        attachments,
                    },
                    window,
                    cx,
                );
            }
            QueueSave::Requeue => {
                if self.enqueue(text, PromptSource::Draft, Delivery::Queue, cx) {
                    self.cancel_edit(window, cx);
                }
            }
        }
        cx.notify();
    }

    pub(crate) fn submit(&mut self, queue: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_compose(cx) || self.busy.is_some() || self.editor.read(cx).is_composing() {
            return;
        }
        if self.loading_commands() || self.accept_selected(window, cx) || !self.enabled(cx) {
            return;
        }
        if self.draft.queue_id().is_some() {
            self.save_queue_edit(window, cx);
            return;
        }
        let Some(text) = self.draft_text(cx) else {
            return;
        };
        if self.draft.goal() {
            self.execute(Action::Goal(text), window, cx);
            return;
        }
        let steering = self.configuration.steering
            && !self.api.client.is_runner()
            && !self.outbox.read(cx).paused();
        let delivery = Delivery::resolve(self.running(), steering, queue);
        if self.enqueue(text, PromptSource::Draft, delivery, cx) {
            self.message_sent(window, cx);
        }
    }

    pub(crate) fn enqueue(
        &mut self,
        text: String,
        source: PromptSource,
        delivery: Delivery,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.can_compose(cx) {
            return false;
        }
        let anchor = self.transcript.read(cx).latest_bot_sequence();
        let Some(delivery) = self.bot.delivery(delivery, anchor) else {
            return false;
        };
        if self.api.client.is_runner()
            && (delivery.is_bot()
                || matches!(source, PromptSource::Command)
                || self.draft_notice().is_some())
        {
            return false;
        }
        let prompt = Prompt::new(text, Vec::new(), delivery);
        let files = match source {
            PromptSource::Draft => std::mem::take(&mut self.files),
            PromptSource::Command => Vec::new(),
        };
        self.outbox
            .update(cx, |outbox, cx| outbox.push(prompt, files, cx));
        cx.notify();
        true
    }

    pub(crate) fn execute(&mut self, action: Action, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_compose(cx)
            || !self.bot.allows(&action)
            || (matches!(action, Action::SendNow(_) | Action::Goal(_))
                && self.outbox.read(cx).paused())
            || self.busy.is_some()
            || (matches!(&action, Action::Fork) && self.configuration.is_side_chat)
        {
            return;
        }
        let action = match action {
            Action::Plan { exit, follow_up } => {
                let Some(approval) = self.submit_plan(exit, follow_up, window, cx) else {
                    return;
                };
                Action::DismissPlan(approval)
            }
            other => other,
        };
        let changes_model = match &action {
            Action::ChooseModel(_) => true,
            Action::Pick(Pick::Config { id, .. }) => self
                .configuration
                .model()
                .is_some_and(|option| &option.id == id),
            _ => false,
        };
        let dismiss_fallback = changes_model.then(|| self.fallback.cursor());
        let busy = match &action {
            Action::Answer { .. } | Action::DismissPlan(_) => Busy::Answer,
            Action::Goal(_) | Action::Update { .. } => Busy::Save,
            Action::Pick(_) | Action::ChooseModel(_) => Busy::Configure,
            Action::Stop => Busy::Stop,
            _ => Busy::Other,
        };
        self.busy = Some(busy);
        self.error = None;
        let api = self.api.clone();
        let answering = self
            .question
            .as_ref()
            .filter(|_| busy == Busy::Answer)
            .map(|q| q.request.clone());
        if answering.is_some() {
            self.invalidate_question(false, cx);
        }
        if let Action::Pick(Pick::Config { id, value }) = &action
            && value == "persistent"
            && let Some(setting) = self
                .configuration
                .options
                .iter()
                .find(|setting| setting.id == *id)
            && setting.current_value != "persistent"
        {
            self.effort
                .insert(self.effort_key(), setting.current_value.clone());
        }
        let task = run_in(
            window,
            cx,
            async move { api.execute(action).await },
            move |this, result, window, cx| {
                let result = if this.api.client.is_runner()
                    && let Some(request) = &answering
                {
                    if !this.awaiting_answer(request) {
                        return;
                    }
                    crate::questions::runner_answer_receipt(request, &mut this.busy, result)
                } else {
                    this.busy = None;
                    result
                };
                this.pending_model = None;
                match result {
                    Ok(effect) => {
                        if let Some(cursor) = dismiss_fallback {
                            this.fallback.dismiss(cursor);
                        }
                        match effect {
                            Effect::Open(id) => cx.emit(ChatEvent::OpenSession(id)),
                            Effect::Goal(goal) => {
                                if let Some(detail) = &mut this.detail {
                                    detail.goal = goal;
                                }
                                if busy == Busy::Save {
                                    this.goal_saved(window, cx);
                                }
                            }
                            Effect::Saved => this.cancel_edit(window, cx),
                            Effect::Removed(id) => {
                                if let Some(detail) = &mut this.detail {
                                    detail.prompt_queue.retain(|item| item.id != id);
                                }
                                if this.draft.queue_id() == Some(&id) {
                                    this.cancel_edit(window, cx);
                                }
                            }
                            Effect::Answered(id) => {
                                if let Some(request) = &answering
                                    && id.as_deref() == Some(request.question_id.as_str())
                                {
                                    this.transcript
                                        .update(cx, |pane, cx| pane.complete_question(request, cx));
                                }
                            }
                            Effect::AnswerQueued(_) => {
                                if let Some(request) = answering {
                                    this.wait_for_runner_answer(request, window, cx);
                                }
                            }
                            Effect::Configured(pick, options) => this.configured(pick, options, cx),
                            Effect::ModelChanged(applied) => this.model_changed(applied, cx),
                            Effect::Refresh => {}
                        }
                        this.changed(window, cx);
                        if busy == Busy::Stop {
                            this.defer_refresh(window, cx);
                        }
                    }
                    Err(err) => {
                        this.error = Some(err.to_string());
                        if answering.is_some() {
                            this.invalidate_question(false, cx);
                        }
                        this.refresh(window, cx);
                    }
                }
            },
        );
        self.track_action(task, cx);
        cx.notify();
    }

    fn model_changed(&mut self, applied: AppliedModel, cx: &mut Context<Self>) {
        ModelPreferences::remember_model(&applied.model, cx);
        self.configuration.unavailable = None;
        self.dismissed_model = None;
        if applied.model.harness != self.harness() {
            self.scope = None;
            self.capabilities = None;
            self.catalog = Default::default();
            self.configuration = crate::config::Configuration {
                is_side_chat: self.is_side_chat,
                ..Default::default()
            };
        }
        if !applied.options.is_empty() {
            self.configuration.replace_options(applied.options);
        } else if let Some(model) = self.configuration.options.iter_mut().find(|s| s.model()) {
            model.current_value = applied.model.value;
        }
        self.update_matches(cx);
    }

    fn configured(&mut self, pick: Pick, options: Vec<crate::Setting>, cx: &mut Context<Self>) {
        match pick {
            Pick::Mode(id) => {
                if let Some(modes) = &mut self.configuration.modes {
                    modes.current_mode_id = id;
                }
            }
            Pick::Config { id, value } => {
                if !options.is_empty() {
                    self.configuration.replace_options(options);
                } else if let Some(option) =
                    self.configuration.options.iter_mut().find(|s| s.id == id)
                {
                    option.current_value = value;
                }
                if self.can_switch_harness(cx)
                    && let Some(setting) = self.configuration.options.iter().find(|s| s.id == id)
                    && let Some(option) = self.configuration.model()
                    && let Some(model) =
                        Model::from_setting(self.harness(), option, &option.current_value)
                {
                    ModelPreferences::remember_setting(&model, setting, cx);
                }
            }
        }
        self.update_matches(cx);
    }

    pub(crate) fn effort_key(&self) -> (String, String) {
        (
            self.harness().into(),
            self.configuration
                .model()
                .map(|m| m.current_value.clone())
                .unwrap_or_default(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn runner_messages_are_limited_to_one_million_utf16_units() {
        let mut text = "a".repeat(999_998);
        text.push('🐚');
        assert!(validate_runner_message(&text, false).is_ok());
        text.push('a');
        assert!(validate_runner_message(&text, false).is_err());
    }

    #[test]
    fn runner_messages_require_text_and_never_ignore_attachments() {
        for blank in ["", " \t\n", "\u{feff} "] {
            assert!(validate_runner_message(blank, false).is_err());
        }
        assert_eq!(
            validate_runner_message("keep my file", true),
            Err(RUNNER_ATTACHMENTS_UNAVAILABLE)
        );
    }

    #[test]
    fn queued_save_never_submits_a_partial_upload_or_overwrites_a_consumed_item() {
        let detail = serde_json::from_value(json!({
            "eventCursor":1,"session":{},"promptQueue":[
                {"id":"queued","text":"edit me"},
                {"id":"steered","text":"working","steered":true}
            ]
        }))
        .unwrap();
        let file: Attachment = serde_json::from_value(json!({
            "fileId":"a","name":"a.txt","kind":"file","mimeType":"text/plain","sizeBytes":44
        }))
        .unwrap();
        let ready = Transfer::Ready(file.clone());
        assert_eq!(
            QueueSave::prepare(
                "queued",
                None,
                &detail,
                [&ready, &Transfer::Uploading].into_iter()
            ),
            QueueSave::Waiting
        );
        assert_eq!(
            QueueSave::prepare(
                "queued",
                None,
                &detail,
                [
                    &Transfer::Uploading,
                    &Transfer::Failed("upload failed".into())
                ]
                .into_iter()
            ),
            QueueSave::Failed
        );
        assert_eq!(
            QueueSave::prepare("queued", None, &detail, [&ready].into_iter()),
            QueueSave::Update(vec![file.clone()])
        );
        for id in ["removed", "steered"] {
            assert_eq!(
                QueueSave::prepare(id, None, &detail, [&ready].into_iter()),
                QueueSave::Requeue
            );
        }
    }

    #[test]
    fn editing_a_consumed_runner_item_never_creates_a_second_prompt() {
        let mut detail: Detail = serde_json::from_value(json!({
            "eventCursor":1,"session":{"id":"chat"},
            "promptQueue":[{"id":"queued","sessionId":"chat","text":"edit me"}]
        }))
        .unwrap();
        detail.runner = true;
        let prepare =
            |detail: &Detail| QueueSave::prepare("queued", None, detail, std::iter::empty());
        assert_eq!(prepare(&detail), QueueSave::Update(Vec::new()));
        detail.prompt_queue.clear();
        assert_eq!(prepare(&detail), QueueSave::SourceChanged);
        detail.runner = false;
        assert_eq!(prepare(&detail), QueueSave::Requeue);
    }

    #[test]
    fn edits_cannot_requeue_a_consumed_app_message_as_the_user_or_replace_another_source() {
        let via = json!({"kind":"app","viewId":"one","plugin":"Charts"});
        let detail: Detail = serde_json::from_value(json!({
            "eventCursor":2,"session":{},"promptQueue":[
                {"id":"app","text":"refresh","attribution":via},
                {"id":"other","text":"refresh","attribution":{"kind":"app","viewId":"two","plugin":"Charts"}}
            ]
        })).unwrap();
        let source = detail.prompt_queue[0].attribution.as_ref();
        let save = |id, source| QueueSave::prepare(id, source, &detail, std::iter::empty());
        assert_eq!(save("app", source), QueueSave::Update(vec![]));
        assert_eq!(save("app", None), QueueSave::SourceChanged);
        assert_eq!(save("other", source), QueueSave::SourceChanged);
        assert_eq!(save("removed", source), QueueSave::SourceChanged);
    }
}
