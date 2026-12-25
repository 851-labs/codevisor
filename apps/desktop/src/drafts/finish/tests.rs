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
