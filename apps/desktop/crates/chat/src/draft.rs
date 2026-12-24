mod files;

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
}

impl DraftState {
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
        if !self.api.client.is_runner() {
            return None;
        }
        self.draft.runner_notice(!self.files.is_empty())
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
        if let Some(Retained { draft, files }) = self.retention.take() {
            self.draft.saved = draft;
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
            this.draft.leave_queue(&mut this.files);
            this.retention
                .save(mem::take(&mut this.draft.saved), mem::take(&mut this.files));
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

    pub(crate) fn set_editor(
        &mut self,
        text: String,
        start: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.set_content(quotes::restore(text), start, window, cx);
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
            self.set_editor(item.text.clone(), false, window, cx);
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
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    fn snapshot(event: ChatEvent) -> ComposerDraft {
        let ChatEvent::DraftChanged(draft) = event else {
            panic!("missing draft event")
        };
        draft
    }

    #[test]
    fn switching_queue_items_preserves_the_ordinary_draft_until_send() {
        let mut state = DraftState::default();
        let mut files = Vec::new();
        let prompt =
            "  🐚 <codevisor-quote role=\"assistant\" message=\"42\">a\nb</codevisor-quote> ";
        let original = snapshot(
            state
                .change_text((prompt.into(), QuoteLinks::default()))
                .unwrap(),
        );
        assert_eq!(to_value(&original).unwrap()["prompt"], prompt);
        let source =
            serde_json::from_value(json!({"kind":"app","viewId":"view","plugin":"Charts"}))
                .unwrap();
        state.begin_queue("first".into(), Some(source), &mut files);
        assert_eq!(state.queue_attribution().unwrap().sender(), "Charts");
        assert_eq!(
            state.change_text(("queued edits".into(), QuoteLinks::default())),
            None
        );
        state.begin_queue("second".into(), None, &mut files);
        assert_eq!(state.queue_id(), Some("second"));
        assert_eq!(state.queue_attribution(), None);
        assert_eq!(
            state.change_text((String::new(), QuoteLinks::default())),
            None
        );
        assert!(state.leave_queue(&mut files));
        assert_eq!(state.saved, original);
        assert!(snapshot(state.sent()).is_empty());
    }

    #[test]
    fn attachment_only_draft_emits_on_upload_and_removal_but_not_preview() {
        let file = json!({"fileId":"uploaded","name":"a.txt","sizeBytes":34,"mimeType":"text/plain","kind":"file"});
        let ready = Upload::Completed(serde_json::from_value(file.clone()).unwrap());
        let mut state = DraftState::default();
        let saved = snapshot(state.set_files(vec![ready.clone()]).unwrap());
        assert!(!saved.is_empty());
        assert_eq!(to_value(saved).unwrap()["attachments"], json!([file]));
        assert_eq!(state.set_files(vec![ready]), None);
        assert!(snapshot(state.set_files(Vec::new()).unwrap()).is_empty());
    }

    #[test]
    fn a_restored_file_blocks_its_own_runner_draft_until_explicitly_removed() {
        let mut state = DraftState {
            saved: serde_json::from_value(json!({
                "prompt": "keep this",
                "attachments": [{
                    "fileId":"prior","name":"photo.png","sizeBytes":42,
                    "mimeType":"image/png","kind":"image"
                }]
            }))
            .unwrap(),
            ..Default::default()
        };
        let mut files = Vec::new();
        assert!(state.runner_notice(false).is_some());
        state.begin_queue("queued".into(), None, &mut files);
        assert!(state.runner_notice(false).is_none());
        assert!(state.runner_notice(true).is_some());
        assert!(state.leave_queue(&mut files));
        assert!(state.runner_notice(false).is_some());
        assert!(
            matches!(&state.saved.attachments[0],Upload::Completed(file) if file.file_id=="prior")
        );
        let draft = snapshot(state.set_files(Vec::new()).unwrap());
        assert_eq!(draft.prompt, "keep this");
        assert!(state.runner_notice(false).is_none());
    }

    #[test]
    fn restored_goal_revision_survives_queue_edits_and_restores_the_original_on_save_or_cancel() {
        for submitted in [false, true] {
            let mut state = DraftState::default();
            state.change_text(("unsent".into(), QuoteLinks::default()));
            state.begin_goal(Some("old objective".into()));
            let empty = snapshot(
                state
                    .change_text((String::new(), QuoteLinks::default()))
                    .unwrap(),
            );
            assert!(!empty.is_empty());
            let saved = snapshot(
                state
                    .change_text(("revised".into(), QuoteLinks::default()))
                    .unwrap(),
            );
            let mut restored = DraftState {
                saved: serde_json::from_value(to_value(saved).unwrap()).unwrap(),
                ..Default::default()
            };
            assert!(restored.runner_notice(false).is_some());
            let mut files = Vec::new();
            restored.begin_queue("first".into(), None, &mut files);
            assert!(!restored.goal());
            restored.leave_queue(&mut files);
            assert!(restored.revising());
            assert_eq!(restored.saved.prompt, "revised");
            let result = snapshot(restored.end_goal(submitted));
            assert_eq!(result.prompt, "unsent");
            assert!(!restored.goal());
            assert!(restored.runner_notice(false).is_none());
        }
    }

    #[test]
    fn replacing_a_quote_with_the_same_literal_survives_goal_edit_and_restore() {
        let text = r#"<codevisor-quote role="user" message="a">body</codevisor-quote>"#;
        let mut state = DraftState::default();
        state.change_text((text.into(), QuoteLinks::default()));
        assert_eq!(state.saved.content().tokens().len(), 1);
        let plain = serde_json::from_value(json!([])).unwrap();
        let saved = snapshot(state.change_text((text.into(), plain)).unwrap());
        assert!(saved.content().tokens().is_empty());
        state.begin_goal(Some("other".into()));
        state.saved = serde_json::from_value(to_value(state.saved).unwrap()).unwrap();
        state.end_goal(false);
        assert_eq!(state.saved, saved);
        assert_eq!(state.saved.content().text().as_ref(), text);
    }

    #[test]
    fn new_goal_keeps_its_prompt_on_escape_and_clears_on_success() {
        let mut state = DraftState::default();
        assert!(snapshot(state.begin_goal(None)).is_empty());
        state.change_text(("new goal".into(), QuoteLinks::default()));
        assert!(state.runner_notice(false).is_some());
        assert_eq!(snapshot(state.end_goal(false)).prompt, "new goal");
        assert!(state.runner_notice(false).is_none());
        state.begin_goal(None);
        assert!(snapshot(state.end_goal(true)).is_empty());
    }
}
