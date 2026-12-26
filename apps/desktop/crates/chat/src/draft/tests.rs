use super::*;
use serde_json::{json, to_value};

#[test]
fn deferred_quotes_stay_with_the_original_draft_until_queue_editing_ends() {
    let mut draft = DraftState::default();
    let mut files = Vec::new();
    let first = r#"<codevisor-quote role="user" message="one">first 🦞</codevisor-quote> "#;
    let second = r#"<codevisor-quote role="assistant" message="two">other</codevisor-quote> "#;
    draft.begin_queue("q1".into(), None, &mut files);
    draft
        .pending_quotes
        .push(first.to_owned(), crate::BotState::Ordinary);
    draft
        .pending_quotes
        .push(second.to_owned(), crate::BotState::Ordinary);
    for _ in 0..2 {
        assert!(draft.deferred_quotes(crate::BotState::Ordinary).is_empty());
    }
    draft.begin_queue("q2".into(), None, &mut files);
    assert!(draft.deferred_quotes(crate::BotState::Ordinary).is_empty());
    draft.leave_queue(&mut files);
    assert!(!draft.is_idle());
    assert_eq!(
        draft.deferred_quotes(crate::BotState::Ordinary),
        [first, second]
    );
    assert!(draft.deferred_quotes(crate::BotState::Ordinary).is_empty());
    assert!(draft.is_idle());
}

#[test]
fn deferred_quotes_do_not_rewrite_a_goal_or_move_between_bot_and_ordinary_history() {
    let mut draft = DraftState::default();
    let first = r#"<codevisor-quote role="assistant" message="one">text</codevisor-quote>"#;
    draft.begin_goal(Some("saved".into()));
    draft
        .pending_quotes
        .push(first.to_owned(), crate::BotState::Ordinary);
    assert!(draft.deferred_quotes(crate::BotState::Ordinary).is_empty());
    assert_eq!(draft.saved.prompt, "saved");
    draft.end_goal(true);
    assert!(draft.deferred_quotes(crate::BotState::Active).is_empty());
    assert!(draft.deferred_quotes(crate::BotState::Ordinary).is_empty());
}

#[test]
fn deferred_quotes_cannot_survive_an_archive_or_a_switch_back_to_an_earlier_history() {
    use crate::BotState::{Active, Archived, Loading, Ordinary};
    let mut pending = PendingQuotes::default();
    assert!(pending.notice().is_none());
    let quote = r#"<codevisor-quote role="assistant" message="one">text</codevisor-quote>"#;
    assert!(pending.push(quote.into(), Ordinary));
    assert!(pending.notice().unwrap().starts_with("Your quote"));
    assert!(pending.push(quote.into(), Ordinary));
    assert!(pending.notice().unwrap().starts_with("2 quotes"));
    pending.revalidate(Loading);
    assert!(!pending.is_empty());
    pending.revalidate(Active);
    pending.revalidate(Ordinary);
    assert!(pending.is_empty());
    assert!(pending.push(quote.into(), Active));
    pending.revalidate(Archived);
    pending.revalidate(Active);
    assert!(pending.is_empty());
}

#[test]
fn deferred_quotes_keep_repeat_requests_but_ignore_plain_typing_and_read_only_modes() {
    let quote = r#"<codevisor-quote role="assistant" message="one">two</codevisor-quote>"#;
    let mut draft = DraftState::default();
    for state in [crate::BotState::Loading, crate::BotState::Archived] {
        draft.pending_quotes.push(quote.to_owned(), state);
    }
    for text in ["\n", "test", "<codevisor-quote>", "", quote, quote] {
        draft
            .pending_quotes
            .push(text.to_owned(), crate::BotState::Active);
    }
    assert_eq!(
        draft.deferred_quotes(crate::BotState::Active),
        [quote, quote]
    );
    assert!(draft.is_idle());
}

fn snapshot(event: ChatEvent) -> ComposerDraft {
    let ChatEvent::DraftChanged(draft) = event else {
        panic!("missing draft event")
    };
    draft
}

#[test]
fn idle_release_keeps_queued_edits_goal_intent_and_whitespace_drafts() {
    let mut state = DraftState::default();
    assert!(state.is_idle());
    let mut files = Vec::new();
    state.begin_queue("item".into(), None, &mut files);
    assert!(!state.is_idle());
    state.leave_queue(&mut files);
    assert!(state.is_idle());
    state.saved.goal = GoalMode::Armed;
    assert!(!state.is_idle());
    state.saved.goal = GoalMode::Off;
    state.saved.prompt = "  ".into();
    assert!(!state.is_idle());
}

#[test]
fn switching_queue_items_preserves_the_ordinary_draft_until_send() {
    let mut state = DraftState::default();
    let mut files = Vec::new();
    let prompt = "  🐚 <codevisor-quote role=\"assistant\" message=\"42\">a\nb</codevisor-quote> ";
    let original = snapshot(
        state
            .change_text((prompt.into(), QuoteLinks::default()))
            .unwrap(),
    );
    assert_eq!(to_value(&original).unwrap()["prompt"], prompt);
    let source =
        serde_json::from_value(json!({"kind":"app","viewId":"view","plugin":"Charts"})).unwrap();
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
    assert!(matches!(&state.saved.attachments[0],Upload::Completed(file) if file.file_id=="prior"));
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

#[test]
fn combined_recovery_drafts_require_removing_excess_files_before_send() {
    let limit = crate::upload::MAX_FILES;
    assert!(files::attachment_notice(limit).is_none());
    assert!(files::attachment_notice(limit + 1).is_some());
    assert!(files::attachment_notice(0).is_none());
}

#[test]
fn recall_persists_the_rendered_quote_and_clears_on_return_to_a_blank_prompt() {
    let mut state = DraftState::default();
    let prompt =
        "Follow <codevisor-quote role=\"assistant\" message=\"id\">大\n🦐</codevisor-quote>";
    let (display, change) = state.recall(prompt.into());
    let saved = snapshot(change.unwrap());
    let restored: ComposerDraft = serde_json::from_value(to_value(saved).unwrap()).unwrap();
    assert_eq!(restored.prompt, prompt);
    assert_eq!(display.tokens().len(), 1);
    assert_eq!(restored.content().tokens().len(), 1);
    assert_eq!(restored.content().text(), display.text());
    assert!(state.recall(prompt.into()).1.is_none());
    let (display, change) = state.recall(String::new());
    assert!(display.text().is_empty());
    assert!(snapshot(change.unwrap()).is_empty());
    assert!(state.is_idle());
}

#[test]
fn recall_while_revising_a_queue_item_cannot_replace_the_underlying_draft() {
    let mut state = DraftState::default();
    let original = snapshot(state.recall("saved".into()).1.unwrap());
    let mut files = Vec::new();
    state.begin_queue("item".into(), None, &mut files);
    let (display, event) = state.recall("previous prompt".into());
    assert_eq!(display.text(), "previous prompt");
    assert!(event.is_none());
    assert!(state.leave_queue(&mut files));
    assert_eq!(state.saved, original);
}
