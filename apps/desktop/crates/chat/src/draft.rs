mod deferred;
mod files;

pub(crate) use deferred::PendingQuotes;

use std::mem;

use desktop_transcript::AppAttribution;
use gpui::{Context, Entity, Window};
use gpui_component::input::InputContent;
use serde::{Deserialize, Serialize};

use crate::{
    ChatEvent, ChatPane,
    attachments::{Chip, Upload},
    quotes::{self, QuoteLinks},
    retention::Retained,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ComposerDraft {
    prompt: String,
    #[serde(skip_serializing_if = "QuoteLinks::is_implicit")]
    quote_links: QuoteLinks,
    #[serde(with = "files")]
    attachments: Vec<Upload>,
    goal: GoalMode,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum GoalMode {
    #[default]
    Off,
    Armed,
    Editing {
        original: String,
        #[serde(default, skip_serializing_if = "QuoteLinks::is_implicit")]
        links: QuoteLinks,
    },
}

impl ComposerDraft {
    pub fn wake_text(&self, runner: bool) -> Option<(&str, &QuoteLinks)> {
        (self.goal == GoalMode::Off
            && (self.attachments.is_empty() || !runner && self.wake_uploads_ready()))
        .then_some((&self.prompt, &self.quote_links))
    }

    pub fn with_prompt(mut self, prompt: String, links: QuoteLinks) -> Self {
        self.prompt = prompt;
        self.quote_links = links;
        self
    }

    pub fn arm_goal(mut self) -> Self {
        if self.goal == GoalMode::Off {
            self.goal = GoalMode::Armed;
        }
        self
    }

    pub fn with_quote_links(mut self, links: QuoteLinks) -> Self {
        self.quote_links = links;
        self
    }

    fn content(&self) -> InputContent {
        self.quote_links.restore(self.prompt.clone())
    }

    pub fn is_empty(&self) -> bool {
        self.prompt.is_empty()
            && self.attachments.is_empty()
            && !matches!(self.goal, GoalMode::Editing { .. })
    }

    pub fn needs_handoff(&self) -> bool {
        !self.is_empty() || self.goal == GoalMode::Armed
    }
}

struct QueueEdit {
    id: String,
    attribution: Option<AppAttribution>,
    original_files: Vec<Entity<Chip>>,
}

#[derive(Default)]
pub(crate) struct DraftState {
    saved: ComposerDraft,
    queue: Option<QueueEdit>,
    pub(crate) pending_quotes: PendingQuotes,
}

impl DraftState {
    pub(crate) fn is_idle(&self) -> bool {
        self.queue.is_none() && !self.saved.needs_handoff() && self.pending_quotes.is_empty()
    }

    pub fn queue_id(&self) -> Option<&str> {
        self.queue.as_ref().map(|edit| edit.id.as_str())
    }

    pub fn queue_attribution(&self) -> Option<&AppAttribution> {
        self.queue.as_ref()?.attribution.as_ref()
    }

    pub fn goal(&self) -> bool {
        self.queue.is_none() && self.saved.goal != GoalMode::Off
    }

    pub fn revising(&self) -> bool {
        self.queue.is_none() && matches!(self.saved.goal, GoalMode::Editing { .. })
    }

    fn runner_notice(&self, has_files: bool) -> Option<&'static str> {
        if self.revising() {
            return Some(
                "This runner can’t edit goals. Cancel the edit to restore your previous draft.",
            );
        }
        if self.goal() {
            return Some(
                "This runner can’t set goals. Exit goal mode to keep this text as a message.",
            );
        }
        let saved_files = self.queue.is_none() && !self.saved.attachments.is_empty();
        (has_files || saved_files)
            .then_some("This runner can’t send attachments. Remove them to send this message.")
    }

    fn begin_queue(
        &mut self,
        id: String,
        attribution: Option<AppAttribution>,
        files: &mut Vec<Entity<Chip>>,
    ) {
        let original_files = self
            .queue
            .take()
            .map_or_else(|| mem::take(files), |edit| edit.original_files);
        self.queue = Some(QueueEdit {
            id,
            attribution,
            original_files,
        });
    }

    fn leave_queue(&mut self, files: &mut Vec<Entity<Chip>>) -> bool {
        let Some(edit) = self.queue.take() else {
            return false;
        };
        *files = edit.original_files;
        true
    }

    fn recall(&mut self, text: String) -> (InputContent, Option<ChatEvent>) {
        let content = quotes::restore(text.clone());
        let event = self.change_text((text, QuoteLinks::default()));
        (content, event)
    }

    fn change_text(&mut self, (prompt, links): (String, QuoteLinks)) -> Option<ChatEvent> {
        if self.queue.is_some() || (self.saved.prompt == prompt && self.saved.quote_links == links)
        {
            return None;
        }
        self.saved.prompt = prompt;
        self.saved.quote_links = links;
        Some(self.changed())
    }

    fn set_files(&mut self, files: Vec<Upload>) -> Option<ChatEvent> {
        if self.saved.attachments == files {
            return None;
        }
        self.saved.attachments = files;
        Some(self.changed())
    }

    fn begin_goal(&mut self, objective: Option<String>) -> ChatEvent {
        self.saved.goal = match objective {
            Some(text) => GoalMode::Editing {
                original: mem::replace(&mut self.saved.prompt, text),
                links: mem::take(&mut self.saved.quote_links),
            },
            None => GoalMode::Armed,
        };
        self.changed()
    }

    fn end_goal(&mut self, submitted: bool) -> ChatEvent {
        match mem::take(&mut self.saved.goal) {
            GoalMode::Editing { original, links } => {
                self.saved.prompt = original;
                self.saved.quote_links = links;
            }
            GoalMode::Armed if submitted => {
                self.saved.prompt.clear();
                self.saved.quote_links = QuoteLinks::default();
            }
            _ => {}
        }
        self.changed()
    }

    fn sent(&mut self) -> ChatEvent {
        self.saved = ComposerDraft::default();
        self.changed()
    }

    fn changed(&self) -> ChatEvent {
        ChatEvent::DraftChanged(self.saved.clone())
    }
}

impl ChatPane {
    pub(crate) fn draft_notice(&self) -> Option<&'static str> {
        if self.api.client.is_runner() {
            return self.draft.runner_notice(!self.files.is_empty());
        }
        files::attachment_notice(self.files.len())
    }

    pub fn restore_draft(
        &mut self,
        draft: ComposerDraft,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !draft.is_empty() && self.draft.saved == draft {
            return;
        }
        let files = draft
            .attachments
            .iter()
            .map(|file| self.mount_attachment(file.restore(self.file_store.as_ref(), false), cx))
            .collect();
        self.draft.saved = draft;
        if self.bot.conversation() && self.draft.goal() {
            self.retention.emit(self.draft.end_goal(false), cx);
        }
        if let Some(edit) = &mut self.draft.queue {
            edit.original_files = files;
            return;
        }
        self.files = files;
        self.show_draft(window, cx);
    }

    pub(crate) fn restore_bot_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let queued = self.draft.leave_queue(&mut self.files);
        let goal = self.draft.goal();
        if goal {
            self.retention.emit(self.draft.end_goal(false), cx);
        }
        if queued || goal {
            self.show_draft(window, cx);
        }
    }

    pub(crate) fn retain_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(Retained {
            draft,
            files,
            pending_quotes,
        }) = self.retention.take()
        {
            self.draft.saved = draft;
            self.draft.pending_quotes = pending_quotes;
            self.draft.pending_quotes.revalidate(self.bot);
            self.files = files;
            for file in &self.files {
                Self::observe_file(file, cx);
            }
            self.show_draft(window, cx);
            let pane = cx.weak_entity();
            cx.defer(move |cx| {
                let _ = pane.update(cx, |this, cx| this.attachments_changed(cx));
            });
        }
        cx.on_release(|this, _| {
            if this.busy != Some(crate::submission::Busy::Answer)
                && let Some(question) = this.question.take()
            {
                this.retention.save_question(question);
            }
            this.draft.leave_queue(&mut this.files);
            this.retention.save(Retained {
                draft: mem::take(&mut this.draft.saved),
                files: mem::take(&mut this.files),
                pending_quotes: mem::take(&mut this.draft.pending_quotes),
            });
        })
        .detach();
    }

    pub(crate) fn editor_changed(&mut self, cx: &mut Context<Self>) {
        self.recall_task = None;
        self.history.reset_cursor();
        if self.draft.queue_id().is_none()
            && let Some(event) = self
                .draft
                .change_text(QuoteLinks::capture(self.editor.read(cx)))
        {
            self.retention.emit(event, cx);
        }
        self.sync_slash(cx);
        cx.notify();
    }

    pub(crate) fn attachments_changed(&mut self, cx: &mut Context<Self>) {
        let files = self
            .draft
            .queue
            .as_ref()
            .map_or(&self.files, |edit| &edit.original_files);
        let uploads = files.iter().map(|f| Upload::capture(f.read(cx))).collect();
        if let Some(event) = self.draft.set_files(uploads) {
            self.retention.emit(event, cx);
        }
        cx.notify();
    }

    fn show_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.history.reset_cursor();
        self.set_content(self.draft.saved.content(), false, window, cx);
    }

    pub(crate) fn recall_prompt(
        &mut self,
        text: String,
        start: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (content, event) = self.draft.recall(text);
        self.set_content(content, start, window, cx);
        if let Some(event) = event {
            self.retention.emit(event, cx);
        }
    }

    fn set_content(
        &mut self,
        content: InputContent,
        start: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.recall_task = None;
        self.editor.update(cx, |editor, cx| {
            editor.set_value(content, window, cx);
            let caret = if start { 0 } else { editor.text().len() };
            editor.set_selected_range(caret..caret, cx);
        });
        self.sync_slash(cx);
        cx.notify();
    }

    pub(crate) fn edit_queued(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_compose(cx) || self.bot.conversation() || self.busy.is_some() {
            return;
        }
        if self.draft.queue_id() != Some(id) {
            let Some(item) = self
                .detail
                .as_ref()
                .and_then(|d| d.queue().find(|item| item.id == id))
            else {
                return;
            };
            self.history.reset_cursor();
            self.draft
                .begin_queue(item.id.clone(), item.attribution.clone(), &mut self.files);
            self.files = item
                .attachments
                .iter()
                .map(|a| self.uploaded(a.clone(), cx))
                .collect();
            self.set_content(quotes::restore(item.text.clone()), false, window, cx);
        }
        self.focus_editor(window, cx);
    }

    pub(crate) fn edit_goal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(goal) = self.detail.as_ref().and_then(|d| d.goal.as_ref()) else {
            return;
        };
        if !self.can_compose(cx)
            || self.api.client.is_runner()
            || self.bot.conversation()
            || self.busy.is_some()
            || self.draft.revising()
        {
            return;
        }
        self.draft.leave_queue(&mut self.files);
        if !self.draft.revising() {
            self.retention
                .emit(self.draft.begin_goal(Some(goal.objective.clone())), cx);
        }
        self.show_draft(window, cx);
        self.focus_editor(window, cx);
    }

    pub(crate) fn arm_goal(&mut self, cx: &mut Context<Self>) {
        if !self.api.client.is_runner() {
            self.retention.emit(self.draft.begin_goal(None), cx);
        }
    }

    pub(crate) fn cancel_edit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.saving() {
            return;
        }
        if self.draft.leave_queue(&mut self.files) {
            self.show_draft(window, cx);
        } else if self.draft.goal() {
            let restore = self.draft.revising();
            self.retention.emit(self.draft.end_goal(false), cx);
            if restore {
                self.show_draft(window, cx);
            }
        }
        self.focus_editor(window, cx);
        cx.notify();
    }

    pub(crate) fn goal_saved(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.retention.emit(self.draft.end_goal(true), cx);
        self.show_draft(window, cx);
        self.focus_editor(window, cx);
    }

    pub(crate) fn message_sent(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.retention.emit(self.draft.sent(), cx);
        self.show_draft(window, cx);
        self.focus_editor(window, cx);
    }
}

#[cfg(test)]
mod tests;
