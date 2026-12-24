use super::{DATABASE, Database, Drafts, LaunchDraft};
use anyhow::Result;
use serde_json::json;
use std::fs;
use uuid::Uuid;

fn launch(text: &str) -> LaunchDraft {
    let mut draft = LaunchDraft::default();
    draft.text = text.into();
    draft
}

fn submit(drafts: &Drafts, storage: &str, scope: &str, id: Uuid, draft: &LaunchDraft) {
    drafts.save_launcher(storage, None, Some(draft.clone()));
    assert!(drafts.begin_pending(storage, scope, id, draft));
}

#[tokio::test]
async fn a_legacy_home_can_move_without_replacing_the_same_pane_chat_or_outbox_key() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let id = Uuid::from_u128(1);
    let key = id.to_string();
    let legacy = json!({"host": {
        "home": {"text": "submitted", "identity": {
            "project": "project", "workspace": "workspace", "session": key,
            "message": "message", "action": "action", "mode_action": id, "progress": "Starting"
        }},
        "panes": {(key.clone()): {"text": "pane"}},
        "chats": {(key.clone()): {"prompt": "reply"}},
        "outboxes": {"owner": {(key.clone()): {
            "machine": "host", "session": key, "messages": [{
                "messageId": "queued", "clientActionId": id, "text": "follow up",
                "delivery": "steer", "uploads": []
            }]
        }}}
    }});
    let path = temp.path().join(DATABASE);
    fs::write(&path, serde_json::to_vec(&legacy)?)?;
    let (drafts, writer) = Drafts::load(temp.path())?;
    assert!(drafts.pending_ids("host", "owner").is_empty());
    let home = drafts.launcher("host", None).unwrap();
    assert_eq!(home.pending_session(), Some(key.as_str()));
    let chat = drafts.chat("host", &key).unwrap();
    let outbox = drafts.outbox("host", "owner", &key).unwrap();
    assert!(drafts.begin_pending("host", "owner", id, &home));
    drafts.checkpoint().await?;
    let saved: Database = serde_json::from_slice(&fs::read(&path)?)?;
    assert!(saved["host"].home.is_none());
    assert!(saved["host"].pending["owner"][0].draft == home);
    drop(drafts);
    writer.await?;

    let (drafts, writer) = Drafts::load(temp.path())?;
    assert!(drafts.launcher("host", None).is_none());
    assert!(drafts.pending_launch("host", "owner", id) == Some(home));
    assert_eq!(drafts.launcher("host", Some(&key)).unwrap().text, "pane");
    assert_eq!(drafts.chat("host", &key), Some(chat));
    assert_eq!(drafts.outbox("host", "owner", &key), Some(outbox));
    drop(drafts);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn a_stale_snapshot_or_occupied_id_never_consumes_home() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (drafts, writer) = Drafts::load(temp.path())?;
    let editor = drafts.clone();
    let id = Uuid::from_u128(1);
    let original: LaunchDraft = serde_json::from_value(json!({
        "text": "same prompt", "files": [{"id": Uuid::from_u128(2), "name": "note"}]
    }))?;
    let mut edited = original.clone();
    edited.files.clear();
    drafts.save_launcher("host", None, Some(original.clone()));
    editor.save_launcher("host", None, Some(edited.clone()));
    assert!(!drafts.begin_pending("host", "owner", id, &original));
    assert!(drafts.pending_ids("host", "owner").is_empty());
    assert!(drafts.begin_pending("host", "owner", id, &edited));
    assert!(editor.launcher("host", None).is_none());
    assert!(!editor.begin_pending("host", "owner", Uuid::from_u128(3), &edited));

    editor.save_launcher("host", None, Some(original.clone()));
    assert!(!drafts.begin_pending("host", "owner", id, &original));
    assert!(editor.launcher("host", None) == Some(original));
    assert!(drafts.pending_launch("host", "owner", id) == Some(edited));
    drop((drafts, editor));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn concurrent_submissions_keep_creation_order_and_leave_the_next_home_alone() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (drafts, writer) = Drafts::load(temp.path())?;
    let callback = drafts.clone();
    let [first, middle, newest] = [2, 3, 1].map(Uuid::from_u128);
    submit(&drafts, "host", "owner", first, &launch("first"));
    submit(&drafts, "host", "owner", middle, &launch("middle"));
    submit(&drafts, "host", "owner", newest, &launch("newest"));
    let home = launch("still typing");
    drafts.save_launcher("host", None, Some(home.clone()));
    let updated = launch("first prepared");
    assert!(callback.save_pending("host", "owner", first, Some(updated.clone())));
    drafts.checkpoint().await?;
    drop((drafts, callback));
    writer.await?;

    let (drafts, writer) = Drafts::load(temp.path())?;
    assert_eq!(drafts.pending_ids("host", "owner"), [newest, middle, first]);
    assert!(drafts.pending_launch("host", "owner", first).as_ref() == Some(&updated));
    assert!(drafts.save_pending("host", "owner", first, Some(updated)));
    let late = drafts.pending_launch("host", "owner", middle).unwrap();
    assert!(drafts.save_pending("host", "owner", middle, None));
    assert!(!drafts.save_pending("host", "owner", middle, Some(late)));
    assert!(!drafts.save_pending("host", "owner", middle, None));
    assert!(drafts.pending_launch("host", "owner", middle).is_none());
    drop(drafts);
    writer.await?;

    let (drafts, writer) = Drafts::load(temp.path())?;
    assert_eq!(drafts.pending_ids("host", "owner"), [newest, first]);
    assert!(drafts.launcher("host", None) == Some(home));
    drop(drafts);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn the_same_id_is_independent_per_storage_and_exact_owner_scope() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (drafts, writer) = Drafts::load(temp.path())?;
    let id = Uuid::from_u128(1);
    let runner = "\0runner\0account\0sandbox";
    submit(&drafts, "host", "owner", id, &launch("original"));
    submit(&drafts, "host", "Owner", id, &launch("replacement"));
    submit(&drafts, runner, "owner", id, &launch("runner"));
    drop(drafts);
    writer.await?;

    let (drafts, writer) = Drafts::load(temp.path())?;
    assert!(drafts.pending_ids(runner, "Owner").is_empty());
    assert!(drafts.pending_launch("host", "owner ", id).is_none());
    assert!(!drafts.save_pending(runner, "Owner", id, Some(launch("late"))));
    assert!(!drafts.save_pending("unknown", "owner", id, None));
    assert!(drafts.save_pending("host", "owner", id, None));
    assert!(drafts.pending_ids("host", "owner").is_empty());
    assert!(!drafts.save_pending("host", "owner", id, Some(launch("late"))));
    assert_eq!(
        drafts.pending_launch("host", "Owner", id).unwrap().text,
        "replacement"
    );
    assert_eq!(
        drafts.pending_launch(runner, "owner", id).unwrap().text,
        "runner"
    );
    drop(drafts);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn reset_revokes_old_handles_even_when_a_new_submission_reuses_the_key() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (mut drafts, writer) = Drafts::load(temp.path())?;
    let stale = drafts.clone();
    let id = Uuid::from_u128(1);
    submit(&drafts, "host", "owner", id, &launch("before"));
    drafts.checkpoint().await?;
    drafts.clear()?;
    drafts.cleared().await?;
    assert!(drafts.pending_ids("host", "owner").is_empty());
    assert!(!drafts.save_pending("host", "owner", id, Some(launch("late"))));

    let fresh = launch("after");
    drafts.save_launcher("host", None, Some(fresh.clone()));
    assert!(!stale.begin_pending("host", "owner", id, &fresh));
    assert!(drafts.begin_pending("host", "owner", id, &fresh));
    assert!(stale.pending_ids("host", "owner").is_empty());
    assert!(stale.pending_launch("host", "owner", id).is_none());
    assert!(!stale.save_pending("host", "owner", id, Some(launch("late"))));
    assert!(!stale.save_pending("host", "owner", id, None));
    drop((drafts, stale));
    writer.await?;

    let (drafts, writer) = Drafts::load(temp.path())?;
    assert!(drafts.pending_launch("host", "owner", id) == Some(fresh));
    drop(drafts);
    writer.await?;
    Ok(())
}
