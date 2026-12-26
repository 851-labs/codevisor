use super::*;
use serde_json::json;

fn opening() -> LaunchDraft {
    serde_json::from_value(json!({
        "text":"opening", "identity": {
            "session":"session","workspace":"workspace","project":"project",
            "message":"first","action":"send","progress":"Starting"
        },
        "next":{"text":"third", "queued":[{
            "id":Uuid::from_u128(1), "action":Uuid::from_u128(2), "text":"second"
        }]}
    }))
    .unwrap()
}

fn messages() -> OutboxSnapshot {
    serde_json::from_value(json!({
        "machine":"peer","session":"session","messages":[{
            "messageId":Uuid::from_u128(1),"clientActionId":Uuid::from_u128(2),
            "text":"second","delivery":"queue","uploads":[]
        }]
    }))
    .unwrap()
}

fn launch<'a>(draft: &'a LaunchDraft, queue: &'a OutboxSnapshot) -> CompletedLaunch<'a> {
    CompletedLaunch {
        source: LaunchSource::Pending("owner", Uuid::from_u128(3)),
        from: "host",
        expected: draft,
        destination: "peer",
        session: "session",
        composer: ComposerDraft::unsent("third".into(), false, &[], ""),
        queued: Some(("verified", queue)),
    }
}

#[tokio::test]
async fn pending_to_chat_and_queue_is_one_durable_move_to_the_verified_peer() -> anyhow::Result<()>
{
    let root = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(root.path())?;
    let draft = opening();
    let queue = messages();
    let id = Uuid::from_u128(3);
    store.save_launcher("host", None, Some(draft.clone()));
    assert!(store.begin_pending("host", "owner", id, &draft));
    store.save_launcher("host", None, Some(LaunchDraft::default()));
    let expected = launch(&draft, &queue).composer;
    let mut wrong_session = launch(&draft, &queue);
    wrong_session.session = "another";
    assert!(!store.complete(wrong_session));
    assert!(store.pending_launch("host", "owner", id).is_some());
    assert!(store.complete(launch(&draft, &queue)));
    assert!(!store.complete(launch(&draft, &queue)));
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (store, writer) = Drafts::load(root.path())?;
    assert!(store.pending_launch("host", "owner", id).is_none());
    assert!(store.launcher("host", None).is_some());
    assert_eq!(store.chat("peer", "session"), Some(expected));
    assert!(store.chat("host", "session").is_none());
    assert_eq!(store.outbox("peer", "verified", "session"), Some(queue));
    assert!(store.outbox("peer", "other", "session").is_none());
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn side_chat_never_overwrites_newer_drafts_queues_or_resets() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let (mut store, writer) = Drafts::load(root.path())?;
    let draft = opening();
    let queue = messages();
    let side = || CompletedLaunch {
        source: LaunchSource::Side("side"),
        ..launch(&draft, &queue)
    };
    let mut newer = draft.clone();
    newer.text.push_str(" changed");
    store.save_launcher("host", Some("side"), Some(newer));
    assert!(!store.complete(side()));
    store.save_launcher("host", Some("side"), Some(draft.clone()));
    store.save_chat(
        "peer",
        "session",
        &ComposerDraft::unsent("kept".into(), false, &[], ""),
    );
    assert!(!store.complete(side()));
    store.save_chat("peer", "session", &ComposerDraft::default());
    store.save_outbox("peer", "verified", "session", &queue);
    assert!(!store.complete(side()));
    assert!(store.launcher("host", Some("side")).as_ref() == Some(&draft));
    store.save_outbox("peer", "verified", "session", &OutboxSnapshot::default());
    assert!(store.complete(side()));
    assert!(store.launcher("host", Some("side")).is_none());
    let stale = store.clone();
    store.clear()?;
    store.save_launcher("host", Some("side"), Some(draft.clone()));
    assert!(!stale.complete(side()));
    assert!(store.chat("peer", "session").is_none());
    drop((stale, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn follow_up_files_have_one_owner_before_and_after_the_durable_move() -> anyhow::Result<()> {
    use desktop_chat::{OpeningBatch, OpeningMessage, staging::StagedFile};
    let root = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(root.path())?;
    let queued = StagedFile {
        id: Uuid::from_u128(10),
        name: "queued.txt".into(),
    };
    let unsent = StagedFile {
        id: Uuid::from_u128(11),
        name: "unsent.txt".into(),
    };
    let mut saved = serde_json::to_value(opening())?;
    saved["next"]["queued"][0]["files"] = json!([queued]);
    saved["next"]["files"] = json!([unsent]);
    let messages: Vec<OpeningMessage> = serde_json::from_value(saved["next"]["queued"].clone())?;
    let draft: LaunchDraft = serde_json::from_value(saved)?;
    store.save_launcher("host", None, Some(draft.clone()));
    assert!(store.begin_pending("host", "owner", Uuid::from_u128(3), &draft));
    store.checkpoint().await?;
    assert!(!store.may_discard_attachment(queued.id));
    assert!(!store.may_discard_attachment(unsent.id));
    {
        let files = store.attachment_store(crate::drafts::attachment_scope("verified", "session"));
        let batch = OpeningBatch::new(
            desktop_core::Client::new("https://example.invalid", None)?,
            "peer".into(),
            "session",
            &messages,
            Some(files.clone()),
        )
        .unwrap();
        let mut ready = launch(&draft, batch.snapshot());
        ready.composer = ready
            .composer
            .with_staged_files(std::slice::from_ref(&unsent), &files)
            .unwrap();
        assert!(store.complete(ready));
        assert!(!store.may_discard_attachment(queued.id));
        assert!(!store.may_discard_attachment(unsent.id));
    }
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (store, writer) = Drafts::load(root.path())?;
    assert!(
        store
            .pending_launch("host", "owner", Uuid::from_u128(3))
            .is_none()
    );
    let outbox = store.outbox("peer", "verified", "session").unwrap();
    let chat = store.chat("peer", "session").unwrap();
    assert!(outbox.staged_files().eq([&queued]));
    assert!(chat.staged_files().eq([&unsent]));
    store.save_outbox("peer", "verified", "session", &OutboxSnapshot::default());
    assert!(store.may_discard_attachment(queued.id));
    assert!(!store.may_discard_attachment(unsent.id));
    store.save_chat("peer", "session", &ComposerDraft::default());
    assert!(store.may_discard_attachment(unsent.id));
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn an_empty_armed_goal_moves_to_the_new_chat_without_becoming_an_ordinary_draft()
-> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(root.path())?;
    let draft = opening();
    let queue = messages();
    store.save_launcher("host", None, Some(draft.clone()));
    assert!(store.begin_pending("host", "owner", Uuid::from_u128(3), &draft));
    let mut handoff = launch(&draft, &queue);
    let armed = ComposerDraft::default().arm_goal();
    assert!(armed.is_empty());
    handoff.composer = armed.clone();
    assert!(store.complete(handoff));
    assert_eq!(store.chat("peer", "session"), Some(armed));
    store.save_chat("peer", "session", &ComposerDraft::default());
    assert!(store.chat("peer", "session").is_none());
    drop(store);
    writer.await?;
    Ok(())
}
