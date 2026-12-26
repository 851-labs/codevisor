use super::*;

#[test]
fn first_prompt_recall_returns_to_empty_and_leaves_changes_alone() {
    let entries = ["", "one", "one", " ", "two"];
    let links = QuoteLinks::default();
    let mut history = History::default();
    let mut step = |current, older| {
        history
            .step(entries.iter().map(|s| (*s, &links)), current, older)
            .map(|(s, _)| s)
    };
    assert_eq!(step("draft", true), None);
    assert_eq!(step("", true).as_deref(), Some("two"));
    assert_eq!(step("two", true).as_deref(), Some("one"));
    assert_eq!(step("one", true), None);
    assert_eq!(step("one", false).as_deref(), Some("two"));
    assert_eq!(step("two", false).as_deref(), Some(""));
    assert_eq!(step("", true).as_deref(), Some("two"));
    assert_eq!(step("two!", false), None);
    assert_eq!(step("two", false), None);
}

#[test]
fn only_submitted_text_leaves_the_independent_draft() {
    let mut next = FollowUps {
        text: "   ".into(),
        ..Default::default()
    };
    assert!(!next.queue(false));
    assert!(next.queued.is_empty());
    next.text = "first follow-up".into();
    assert!(next.queue(false));
    assert!(next.text.is_empty());
    next.text = "second follow-up".into();
    assert!(next.queue(true));
    let id = next.queued[0].id();
    next.text = "private note".into();
    next.queued.retain(|m| m.id() != id);
    assert_eq!(
        next.recover("opening", &QuoteLinks::default()).0,
        "opening\n\nsecond follow-up\n\nprivate note"
    );
    assert_eq!(next.text, "private note");
}

#[test]
fn runner_rejection_keeps_the_draft_and_queue_intact() {
    let mut next = FollowUps {
        text: "accepted".into(),
        ..Default::default()
    };
    assert!(next.queue(true));
    next.text = "🌊".repeat(500_001);
    let before = next.clone();
    assert!(!next.queue(true));
    assert!(before == next);
}

#[tokio::test]
async fn retry_retains_the_queue_but_a_new_destination_turns_it_back_into_a_draft()
-> anyhow::Result<()> {
    use crate::launch::{ActiveDraft, Target};
    let temp = tempfile::tempdir()?;
    let (store, writer) = crate::drafts::Drafts::load(temp.path())?;
    let (mut draft, _) = ActiveDraft::restore(
        "local".into(),
        "key".into(),
        store.clone(),
        &Default::default(),
        None,
        None,
    );
    draft.identity.begin();
    draft.next.text = "local queue".into();
    assert!(draft.next.queue(false));
    draft.next.text = "private draft".into();
    let id = draft.next.queued[0].id();
    draft.save("opening");
    draft.identity.retry_failed_worktree();
    draft.save("opening");
    assert_eq!(draft.next.queued[0].id(), id);
    draft.identity = Default::default();
    draft.target = Target::Scratch;
    draft.save("opening");
    assert!(draft.next.queued.is_empty());
    assert_eq!(draft.next.text, "local queue\n\nprivate draft");
    assert!(
        store
            .launcher("key", None)
            .is_some_and(|saved| saved.next == draft.next)
    );
    drop((store, draft));
    writer.await?;
    Ok(())
}

#[test]
fn file_only_messages_remain_separate_until_the_destination_changes() {
    let file = |id, name: &str| StagedFile {
        id: uuid::Uuid::from_u128(id),
        name: name.to_owned(),
    };
    let first = file(1, "first.txt");
    let second = file(2, "second.txt");
    let draft = file(3, "third.txt");
    let mut next = FollowUps {
        files: vec![first.clone()],
        ..Default::default()
    };
    assert!(!next.queue(true));
    assert!(next.queue(false));
    assert!(next.files.is_empty());
    let id = next.queued[0].id();
    next.text = "next".to_owned();
    next.files.push(second.clone());
    assert!(next.queue(false));
    next.text = "unsent".to_owned();
    next.files.push(draft.clone());
    let mut restored: FollowUps =
        serde_json::from_slice(&serde_json::to_vec(&next).unwrap()).unwrap();
    assert!(restored == next);
    assert_eq!(restored.queued[0].id(), id);
    assert_eq!(restored.queued[0].files, std::slice::from_ref(&first));
    assert_eq!(restored.queued[1].files, std::slice::from_ref(&second));
    assert_eq!(restored.files, std::slice::from_ref(&draft));
    restored.reset_destination();
    assert!(restored.queued.is_empty());
    assert_eq!(restored.text, "next\n\nunsent");
    assert_eq!(restored.files, [first, second, draft]);
}

#[test]
fn a_pending_goal_survives_relaunch_without_becoming_an_ordinary_send() {
    let mut saved: FollowUps =
        serde_json::from_str(r#"{"text":"my objective","goal":true}"#).unwrap();
    for runner in [false, true] {
        assert!(!saved.queue(runner));
        assert_eq!(saved.text, "my objective");
        assert!(saved.queued.is_empty());
    }
    assert_eq!(serde_json::to_value(saved).unwrap()["goal"], true);
    assert!(
        !serde_json::from_str::<FollowUps>(r#"{"goal":true}"#)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn model_changes_are_bound_to_the_destination_and_do_not_consume_the_follow_up() {
    let mut saved: FollowUps = serde_json::from_str(
        r#"{
        "text":"later",
        "settings":{"harness":"studio","original":"a","field":"model","parameters":{},
          "model":{"from":"a","value":"b","action":"00000000-0000-4000-8000-000000000001"}}
    }"#,
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(&saved).unwrap()["settings"]["model"]["value"],
        "b"
    );
    assert!(saved.queue(false));
    saved.reset_destination();
    assert!(
        serde_json::to_value(&saved)
            .unwrap()
            .get("settings")
            .is_none()
    );
    assert_eq!(saved.text, "later");
}
