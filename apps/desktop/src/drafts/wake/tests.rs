use super::*;
use serde_json::json;

fn runner(account: &str, device: &str, sandbox: &str) -> Owner {
    serde_json::from_value(json!({
        "server":device,"runner":sandbox,
        "route":{"relay":{"account":account,"device":device}}
    }))
    .unwrap()
}

fn chat() -> SuspendedChat {
    SuspendedChat::new(
        &runner("account", "dev", "box"),
        "runner/box".into(),
        "side",
    )
    .unwrap()
}

fn draft(prompt: &str) -> ComposerDraft {
    ComposerDraft::default().with_prompt(prompt.into(), Default::default())
}

#[test]
fn runner_storage_requires_an_exact_sandbox_and_account_scope() {
    let owner = runner("account", "dev", "box");
    let place = |owner: &Owner, instance: &str| SuspendedChat::new(owner, instance.into(), "side");
    assert!(place(&owner, "runner/other").is_none());
    assert!(place(&owner, "dev").is_none());
    assert!(place(&runner("other", "dev", "box"), "runner/box").unwrap() != chat());
    assert!(place(&runner("account", "next", "box"), "runner/box").unwrap() == chat());
    let server: Owner = serde_json::from_value(json!({
        "server":"source","instance":"machine",
        "route":{"relay":{"account":"account","device":"guest"}}
    }))
    .unwrap();
    assert!(place(&server, "runner/box").is_none());
    assert!(!place(&server, "machine").unwrap().runner);
}

#[tokio::test]
async fn waking_moves_one_draft_to_the_existing_outbox_and_preserves_both_messages_on_restart()
-> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let chat = chat();
    let old = draft("previous");
    let new = draft("A follow-up");
    assert!(chat.save(&store, &ComposerDraft::default(), &old));
    let earlier = chat.queue(&store, &old)?;
    assert!(chat.save(&store, &ComposerDraft::default(), &new));
    assert!(chat.queue(&store, &old).is_err());
    let current = chat.queue(&store, &new)?;
    assert!(chat.queue(&store, &new).is_err());
    assert!(chat.contains(&store, &earlier));
    assert!(chat.contains(&store, &current));
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (store, writer) = Drafts::load(temp.path())?;
    assert!(chat.draft(&store).is_empty());
    assert!(chat.contains(&store, &earlier));
    assert!(chat.contains(&store, &current));
    let sibling = SuspendedChat {
        session: "main".into(),
        ..chat.clone()
    };
    assert!(!sibling.contains(&store, &current));
    assert!(
        store
            .outbox(&chat.storage, "runner/other", "side")
            .is_none()
    );
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn late_changes_and_resets_cannot_queue_or_erase_a_draft() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (mut store, writer) = Drafts::load(temp.path())?;
    let chat = chat();
    let old = draft("earlier");
    let current = draft("updated elsewhere");
    assert!(chat.save(&store, &ComposerDraft::default(), &old));
    store.save_chat(&chat.storage, "side", &current);
    assert!(!chat.save(&store, &old, &ComposerDraft::default()));
    assert!(chat.queue(&store, &old).is_err());
    assert_eq!(chat.draft(&store), current);
    let stale = store.clone();
    store.clear()?;
    assert!(chat.queue(&stale, &current).is_err());
    assert!(!chat.save(&stale, &ComposerDraft::default(), &old));
    store.cleared().await?;
    assert!(chat.draft(&store).is_empty());
    drop((stale, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn withdrawal_keeps_a_duplicate_and_the_new_draft_across_restart() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let chat = chat();
    let repeated = draft("one copy");
    let next = draft("keep typing");
    let send = || {
        assert!(chat.save(&store, &ComposerDraft::default(), &repeated));
        chat.queue(&store, &repeated)
    };
    let first = send()?;
    let second = send()?;
    assert_ne!(first.id(), second.id());
    assert_eq!(first.preview(), second.preview());
    assert!(chat.save(&store, &ComposerDraft::default(), &next));
    let other = SuspendedChat {
        session: "elsewhere".into(),
        ..chat.clone()
    };
    assert!(!other.withdraw(&store, &first));
    assert!(chat.withdraw(&store, &first));
    assert!(!chat.withdraw(&store, &first));
    assert!(chat.contains(&store, &second));
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (store, writer) = Drafts::load(temp.path())?;
    assert!(!chat.contains(&store, &first));
    assert!(chat.contains(&store, &second));
    assert!(chat.draft(&store) == next);
    assert!(chat.withdraw(&store, &second));
    assert!(
        store
            .outbox(&chat.storage, &chat.instance, &chat.session)
            .is_none()
    );
    assert!(chat.draft(&store) == next);
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn interruption_preserves_uploaded_files_and_rejects_stale_offline_edits() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let owner = serde_json::from_value(json!({
        "server": "machine", "instance":"installation",
        "route":{"relay":{"account":"person","device":"device"}}
    }))?;
    let chat = SuspendedChat::new(&owner, "installation".into(), "one").unwrap();
    let ready: ComposerDraft = serde_json::from_value(json!({
        "attachments":[{"fileId":"image","name":"Photo.jpg","mimeType":"image/jpeg","sizeBytes":57,"kind":"image"}]
    }))?;
    store.save_chat(&chat.storage, &chat.session, &ready);
    let original = chat.draft(&store);
    let edit = original
        .clone()
        .with_prompt("Take another look".into(), Default::default());
    assert!(chat.save(&store, &original, &edit));
    assert!(!chat.save(&store, &original, &ComposerDraft::default()));
    assert!(chat.queue(&store, &original).is_err());
    let first = chat.queue(&store, &edit)?;
    assert!(chat.draft(&store).is_empty());
    store.save_chat(&chat.storage, &chat.session, &ready);
    let second = chat.queue(&store, &ready)?;
    assert_ne!(first.id(), second.id());
    assert!(chat.withdraw(&store, &first));
    assert!(!chat.withdraw(&store, &first));
    assert!(chat.contains(&store, &second));
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (store, writer) = Drafts::load(temp.path())?;
    assert!(chat.contains(&store, &second));
    let changed = SuspendedChat {
        instance: "other".into(),
        ..chat.clone()
    };
    assert!(!changed.contains(&store, &second));
    assert!(!changed.withdraw(&store, &second));
    assert!(!chat.contains(&store, &first));
    drop(store);
    writer.await?;
    Ok(())
}
