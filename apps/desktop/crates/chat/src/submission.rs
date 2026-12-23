use std::collections::HashMap;

use desktop_ui::run_in;
use gpui::{App, Context, Entity, Global, Window};

use crate::{
    ChatEvent, ChatPane,
    action::{Action, Delivery, Effect, Prompt},
    attachments::Chip,
    config::Pick,
    session::Queued,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Busy {
    Answer,
    Stop,
    Save,
    Configure,
    Other,
}

#[derive(Default)]
pub(crate) struct Draft {
    text: String,
    files: Vec<Entity<Chip>>,
}

#[derive(Default)]
struct Drafts(HashMap<(String, String), Draft>);
impl Global for Drafts {}

pub(crate) enum Edit {
    Compose,
    Goal,
    ReviseGoal(String),
    Queue { id: String, stash: Draft },
}

impl Edit {
    pub fn goal(&self) -> bool {
        matches!(self, Self::Goal | Self::ReviseGoal(_))
    }
    pub fn queue_id(&self) -> Option<&str> {
        if let Self::Queue { id, .. } = self {
            Some(id)
        } else {
            None
        }
    }
}

impl ChatPane {
    pub(crate) fn restore_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let key = (
            self.api.client.base_url().to_owned(),
            self.session_id.clone(),
        );
        if let Some(draft) = cx.default_global::<Drafts>().0.remove(&key) {
            self.set_editor(draft.text, false, window, cx);
            self.files = draft.files;
            for file in &self.files {
                Self::observe_file(file, cx);
            }
        }
        cx.on_release(move |this, cx| {
            let draft = match std::mem::replace(&mut this.edit, Edit::Compose) {
                Edit::Queue { stash, .. } => stash,
                Edit::ReviseGoal(text) => Draft {
                    text,
                    files: std::mem::take(&mut this.files),
                },
                _ => this.take_draft(cx),
            };
            if !draft.text.is_empty() || !draft.files.is_empty() {
                cx.default_global::<Drafts>().0.insert(key, draft);
            }
        })
        .detach();
    }
    fn take_draft(&mut self, cx: &App) -> Draft {
        Draft {
            text: crate::quotes::prompt(self.editor.read(cx)),
            files: std::mem::take(&mut self.files),
        }
    }
    pub(crate) fn set_editor(
        &mut self,
        text: String,
        start: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.editor.update(cx, |editor, cx| {
            let content = crate::quotes::restore(text);
            editor.set_value(content, window, cx);
            let caret = if start { 0 } else { editor.text().len() };
            editor.set_selected_range(caret..caret, cx);
        });
        self.sync_slash(cx);
        cx.notify();
    }
    pub(crate) fn edit_queued(
        &mut self,
        item: &Queued,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy.is_some() {
            return;
        }
        if self.edit.goal() {
            self.cancel_edit(window, cx);
        }
        let stash = match std::mem::replace(&mut self.edit, Edit::Compose) {
            Edit::Queue { stash, .. } => stash,
            _ => self.take_draft(cx),
        };
        self.edit = Edit::Queue {
            id: item.id.clone(),
            stash,
        };
        self.files = item
            .attachments
            .iter()
            .map(|a| self.uploaded(a.clone(), cx))
            .collect();
        self.set_editor(item.text.clone(), false, window, cx);
        self.focus_editor(window, cx);
    }

    pub(crate) fn edit_goal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(objective) = self
            .detail
            .as_ref()
            .and_then(|d| d.goal.as_ref())
            .map(|g| g.objective.clone())
        else {
            return;
        };
        if self.busy.is_some() {
            return;
        }
        self.cancel_edit(window, cx);
        self.edit = Edit::ReviseGoal(crate::quotes::prompt(self.editor.read(cx)));
        self.set_editor(objective, false, window, cx);
        self.focus_editor(window, cx);
    }
    pub(crate) fn cancel_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy == Some(Busy::Save) {
            return;
        }
        match std::mem::replace(&mut self.edit, Edit::Compose) {
            Edit::Queue { stash, .. } => {
                self.files = stash.files;
                self.set_editor(stash.text, false, window, cx);
            }
            Edit::ReviseGoal(previous) => self.set_editor(previous, false, window, cx),
            _ => {}
        }
        self.focus_editor(window, cx);
        cx.notify();
    }

    pub(crate) fn has_draft(&self, cx: &App) -> bool {
        self.editor
            .read(cx)
            .text()
            .chars()
            .any(|c| !c.is_whitespace())
            || (!self.edit.goal() && !self.files.is_empty())
    }
    pub(crate) fn enabled(&self, cx: &App) -> bool {
        self.busy.is_none()
            && !self.loading_commands()
            && self.detail.as_ref().is_some_and(|d| {
                d.update_gate.is_none()
                    && (self.edit.queue_id().is_some() || !self.configuration.requires_selection(d))
            })
            && self.has_draft(cx)
            && (self.edit.goal() || self.files.iter().all(|f| f.read(cx).error().is_none()))
            && (self.edit.queue_id().is_none()
                || self.files.iter().all(|f| f.read(cx).attachment().is_some()))
    }
    pub(crate) fn submit(&mut self, queue: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() || self.editor.read(cx).is_composing() {
            return;
        }
        if self.accept_selected(window, cx) || !self.enabled(cx) {
            return;
        }
        let text = crate::quotes::prompt(self.editor.read(cx))
            .trim()
            .to_owned();
        if self.edit.goal() {
            self.execute(Action::Goal(text), window, cx);
            return;
        }
        if let Some(id) = self.edit.queue_id() {
            if self
                .detail
                .as_ref()
                .is_some_and(|d| d.queue().any(|q| q.id == id))
            {
                let attachments = self
                    .files
                    .iter()
                    .filter_map(|f| f.read(cx).attachment().cloned())
                    .collect();
                self.execute(
                    Action::Update {
                        id: id.to_owned(),
                        text,
                        attachments,
                    },
                    window,
                    cx,
                );
            } else {
                let files = std::mem::take(&mut self.files);
                self.enqueue(text, files, Delivery::Queue, cx);
                self.cancel_edit(window, cx);
            }
            return;
        }
        let delivery = Delivery::resolve(self.running(), self.configuration.steering, queue);
        let files = std::mem::take(&mut self.files);
        self.set_editor(String::new(), true, window, cx);
        self.enqueue(text, files, delivery, cx);
        self.focus_editor(window, cx);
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
        let question_id = self
            .question
            .as_ref()
            .map(|q| q.request.question_id.clone());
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
                                    if matches!(this.edit, Edit::Goal) {
                                        this.set_editor(String::new(), true, window, cx);
                                    }
                                    this.cancel_edit(window, cx);
                                }
                            }
                            Effect::Saved => this.cancel_edit(window, cx),
                            Effect::Answered(prompt) => {
                                if this.question.as_ref().map(|q| &q.request.question_id)
                                    == question_id.as_ref()
                                {
                                    this.sync_question(None, window, cx);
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
