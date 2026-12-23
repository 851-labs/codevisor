use desktop_ui::run_in;
use gpui::{App, Context, Entity, Window};

use crate::{
    ChatEvent, ChatPane,
    action::{Action, Delivery, Effect, Prompt},
    attachments::{Chip, Transfer},
    config::Pick,
    session::{Attachment, Detail},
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

#[derive(Debug, PartialEq, Eq)]
enum QueueSave {
    Waiting,
    Failed,
    Update(Vec<Attachment>),
    Requeue,
}

impl QueueSave {
    fn prepare<'a>(id: &str, detail: &Detail, files: impl Iterator<Item = &'a Transfer>) -> Self {
        let mut ready = Vec::new();
        let mut pending = false;
        for file in files {
            match file {
                Transfer::Failed(_) => return Self::Failed,
                Transfer::Uploading => pending = true,
                Transfer::Ready(file) => ready.push(file.clone()),
            }
        }
        if pending {
            return Self::Waiting;
        }
        if detail.queue().any(|q| q.id == id) {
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
        if self.busy.is_some() || !self.has_draft(cx) {
            return false;
        }
        if self.draft.queue_id().is_some() {
            return true;
        }
        !self.loading_commands()
            && self.detail.as_ref().is_some_and(|d| {
                d.update_gate.is_none() && !self.configuration.requires_selection(d)
            })
            && (self.draft.goal() || self.files.iter().all(|f| f.read(cx).error().is_none()))
    }

    pub(crate) fn save_queue_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(id), Some(detail)) = (self.draft.queue_id(), self.detail.as_ref()) else {
            return;
        };
        if !matches!(self.busy, None | Some(Busy::Uploading))
            || !self.has_draft(cx)
            || self.editor.read(cx).is_composing()
        {
            return;
        }
        self.menu.close();
        let files = self.files.iter().map(|file| &file.read(cx).state);
        let save = QueueSave::prepare(id, detail, files);
        self.busy = None;
        match save {
            QueueSave::Waiting => self.busy = Some(Busy::Uploading),
            QueueSave::Failed => {
                self.error = Some(
                    "An attachment failed to upload. Retry or remove it, then send again.".into(),
                )
            }
            QueueSave::Update(attachments) => {
                let text = crate::quotes::prompt(self.editor.read(cx))
                    .trim()
                    .to_owned();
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
                let text = crate::quotes::prompt(self.editor.read(cx))
                    .trim()
                    .to_owned();
                let files = std::mem::take(&mut self.files);
                self.enqueue(text, files, Delivery::Queue, cx);
                self.cancel_edit(window, cx);
            }
        }
        cx.notify();
    }

    pub(crate) fn submit(&mut self, queue: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() || self.editor.read(cx).is_composing() {
            return;
        }
        if self.loading_commands() || self.accept_selected(window, cx) || !self.enabled(cx) {
            return;
        }
        if self.draft.queue_id().is_some() {
            self.save_queue_edit(window, cx);
            return;
        }
        let text = crate::quotes::prompt(self.editor.read(cx))
            .trim()
            .to_owned();
        if self.draft.goal() {
            self.execute(Action::Goal(text), window, cx);
            return;
        }
        let delivery = Delivery::resolve(self.running(), self.configuration.steering, queue);
        let files = std::mem::take(&mut self.files);
        self.enqueue(text, files, delivery, cx);
        self.message_sent(window, cx);
    }

    pub(crate) fn enqueue(
        &mut self,
        text: String,
        files: Vec<Entity<Chip>>,
        delivery: Delivery,
        cx: &mut Context<Self>,
    ) {
        let prompt = Prompt::new(text, Vec::new(), delivery);
        self.outbox
            .update(cx, |outbox, cx| outbox.push(prompt, files, cx));
        cx.notify();
    }

    pub(crate) fn execute(&mut self, action: Action, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        let busy = match &action {
            Action::Answer { .. } | Action::Plan { .. } => Busy::Answer,
            Action::Goal(_) | Action::Update { .. } => Busy::Save,
            Action::Pick(_) => Busy::Configure,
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
        run_in(
            window,
            cx,
            async move { api.execute(action).await },
            move |this, result, window, cx| {
                this.busy = None;
                match result {
                    Ok(effect) => {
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
                                if this.draft.queue_id() == Some(&id) {
                                    this.cancel_edit(window, cx);
                                }
                            }
                            Effect::Answered(prompt) => {
                                if let Some(request) = &answering {
                                    this.transcript
                                        .update(cx, |pane, cx| pane.complete_question(request, cx));
                                }
                                if let Some(text) = prompt {
                                    this.enqueue(text, Vec::new(), Delivery::Steer, cx);
                                }
                            }
                            Effect::Configured(pick) => this.configured(pick, cx),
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
        )
        .detach();
        cx.notify();
    }

    fn configured(&mut self, pick: Pick, cx: &mut Context<Self>) {
        match pick {
            Pick::Mode(id) => {
                if let Some(modes) = &mut self.configuration.modes {
                    modes.current_mode_id = id;
                }
            }
            Pick::Config { id, value } => {
                if let Some(option) = self.configuration.options.iter_mut().find(|s| s.id == id) {
                    if option.model() {
                        self.configuration.unavailable = None;
                    }
                    option.current_value = value;
                }
            }
            Pick::Switch { .. } => self.scope = None,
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
                &detail,
                [&ready, &Transfer::Uploading].into_iter()
            ),
            QueueSave::Waiting
        );
        assert_eq!(
            QueueSave::prepare(
                "queued",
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
            QueueSave::prepare("queued", &detail, [&ready].into_iter()),
            QueueSave::Update(vec![file.clone()])
        );
        for id in ["removed", "steered"] {
            assert_eq!(
                QueueSave::prepare(id, &detail, [&ready].into_iter()),
                QueueSave::Requeue
            );
        }
    }
}
