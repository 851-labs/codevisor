use super::{ChatPane, Chip, Context, DraftState, Entity, InputContent, QueueEdit, Window, mem};
use crate::{BotState, retention::Retained, submission::Busy};

pub(crate) struct SuspendedEdit {
    edit: QueueEdit,
    content: InputContent,
}

impl DraftState {
    pub(crate) fn suspend(
        &mut self,
        files: &mut Vec<Entity<Chip>>,
        content: impl FnOnce() -> InputContent,
    ) -> Retained {
        Retained {
            draft: mem::take(&mut self.saved),
            files: mem::take(files),
            pending_quotes: mem::take(&mut self.pending_quotes),
            edit: self.queue.take().map(|edit| SuspendedEdit {
                edit,
                content: content(),
            }),
        }
    }

    fn resume(
        &mut self,
        retained: Retained,
        files: &mut Vec<Entity<Chip>>,
        bot: BotState,
    ) -> InputContent {
        self.saved = retained.draft;
        self.pending_quotes = retained.pending_quotes;
        self.pending_quotes.revalidate(bot);
        *files = retained.files;
        if let Some(held) = retained.edit {
            self.queue = Some(held.edit);
            if !bot.conversation() {
                return held.content;
            }
            self.leave_queue(files);
        }
        self.saved.content()
    }
}

impl ChatPane {
    pub(crate) fn retain_draft(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(retained) = self.retention.take() {
            let content = self.draft.resume(retained, &mut self.files, self.bot);
            if let Some(edit) = &self.draft.queue {
                for file in &edit.original_files {
                    Self::observe_file(file, cx);
                }
            }
            for file in &self.files {
                Self::observe_composer_upload(file, window, cx);
            }
            self.set_content(content, false, window, cx);
            let pane = cx.weak_entity();
            cx.defer(move |cx| {
                let _ = pane.update(cx, |this, cx| this.attachments_changed(cx));
            });
        }
        cx.on_release(|this, cx| {
            if this.busy != Some(Busy::Answer)
                && let Some(question) = this.question.take()
            {
                this.retention.save_question(question);
            }
            let retained = this
                .draft
                .suspend(&mut this.files, || this.editor.read(cx).content());
            this.retention.save(retained);
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ComposerDraft, quotes};

    #[test]
    fn restoring_an_edit_keeps_its_original_sender_and_the_stashed_draft_separate() {
        let mut state = DraftState::default();
        let mut files = Vec::new();
        let markup =
            r#"<codevisor-quote role="assistant" message="s">the answer</codevisor-quote>"#;
        state.saved = ComposerDraft::default()
            .with_prompt("my own draft".into(), Default::default())
            .arm_goal();
        let original = state.saved.clone();
        let sender = serde_json::from_value(serde_json::json!({
            "kind":"app","viewId":"view","plugin":"Charts"
        }))
        .unwrap();
        state.begin_queue("message".into(), Some(sender), &mut files);
        let mut held = state.suspend(&mut files, || quotes::restore(markup.into()));
        for _ in 0..2 {
            let mut pane = DraftState::default();
            let content = pane.resume(held, &mut files, BotState::Ordinary);
            assert_eq!(pane.queue_id(), Some("message"));
            assert_eq!(pane.queue_attribution().unwrap().sender(), "Charts");
            assert!(!pane.goal());
            assert_eq!(content.tokens().len(), 1);
            assert_eq!(pane.saved, original);
            held = pane.suspend(&mut files, || content);
        }
        let mut reopened = DraftState::default();
        reopened.resume(held, &mut files, BotState::Loading);
        assert!(reopened.leave_queue(&mut files));
        assert!(reopened.goal());
        assert_eq!(reopened.saved, original);
    }

    #[test]
    fn a_plain_text_edit_stays_literal_and_does_not_move_to_a_bot() {
        let literal = r#"<codevisor-quote role="user" message="u">literal</codevisor-quote>"#;
        for bot in [BotState::Ordinary, BotState::Active, BotState::Archived] {
            let mut draft = DraftState::default();
            let mut files = Vec::new();
            draft.change_text(("original".into(), Default::default()));
            draft.begin_queue("q".into(), None, &mut files);
            let held = draft.suspend(&mut files, || InputContent::new(literal.to_owned()));
            let mut pane = DraftState::default();
            let content = pane.resume(held, &mut files, bot);
            assert!(content.tokens().is_empty());
            if bot == BotState::Ordinary {
                assert_eq!(content.text().as_ref(), literal);
                assert_eq!(pane.queue_id(), Some("q"));
            } else {
                assert_eq!(content.text().as_ref(), "original");
                assert_eq!(pane.queue_id(), None);
            }
        }
    }

    #[test]
    fn the_ordinary_editor_does_not_need_a_second_copy_of_its_contents() {
        let mut draft = DraftState::default();
        let mut files = Vec::new();
        draft.change_text(("typing".into(), Default::default()));
        let held = draft.suspend(&mut files, || panic!("only queue edits need the editor"));
        assert!(held.edit.is_none());
        assert_eq!(
            draft
                .resume(held, &mut files, BotState::Ordinary)
                .text()
                .as_ref(),
            "typing"
        );
    }
}
