use super::*;
use crate::profile::sidebar::Route;
use desktop_chat::{ComposerDraft, OutboxSnapshot};
use serde_json::json;

fn owner(route: Route, instance: &str) -> Owner {
    Owner::new(
        &serde_json::from_value(json!({
            "id":"server","machineId":instance,"name":"Machine","platform":"linux","version":"1"
        }))
        .unwrap(),
        route,
    )
}

#[test]
fn ambiguous_or_unknown_connections_cannot_claim_legacy_chat_data() {
    let home = owner(Route::Development, "one");
    let peer = owner(Route::Direct("https://example.com".into()), "one");
    let replacement = owner(Route::Development, "two");
    let mut prefs = Preferences::default();
    assert!(!peer.can_adopt_chats(&prefs));
    assert!(home.can_adopt_chats(&prefs));
    assert!(!owner(Route::Development, "").can_adopt_chats(&prefs));
    prefs.servers.insert(peer.state_key(), Default::default());
    assert!(peer.can_adopt_chats(&prefs));
    assert!(!home.can_adopt_chats(&prefs));
    assert!(!replacement.can_adopt_chats(&prefs));
    prefs.servers.insert(home.state_key(), Default::default());
    assert!(!home.can_adopt_chats(&prefs));
    assert!(!peer.can_adopt_chats(&prefs));
}

#[tokio::test]
async fn migration_keeps_the_matching_outbox_and_composer_together_across_restarts()
-> anyhow::Result<()> {
    let home = owner(Route::Development, "one");
    let peer = owner(Route::Direct("http://localhost:4300".into()), "one");
    let key = chat_storage(&home.pending_scope());
    let other = chat_storage(&peer.pending_scope());
    let temp = tempfile::tempdir()?;
    let (saved, worker) = Drafts::load(temp.path())?;
    let note = ComposerDraft::unsent("Before upgrade".into(), false, &[], "");
    let outgoing: OutboxSnapshot = serde_json::from_value(json!({
        "machine":"server","session":"chat","messages":[{
            "messageId":"original","clientActionId":"1082917e-ea9f-46af-8624-3a0995c1643b",
            "text":"not delivered","delivery":"steer","uploads":[]
        }]
    }))?;
    saved.save_chat("server", "chat", &note);
    for scope in ["one", "two"] {
        saved.save_outbox("server", scope, "chat", &outgoing);
    }
    let prefs = Preferences::default();
    saved.adopt_chats(&peer, Some("one"), &prefs);
    saved.adopt_chats(&home, None, &prefs);
    assert!(saved.chat(&other, "chat").is_none());
    assert_eq!(saved.chat("server", "chat").as_ref(), Some(&note));
    saved.adopt_chats(&home, Some("one"), &prefs);
    assert_eq!(saved.chat(&key, "chat").as_ref(), Some(&note));
    assert!(saved.chat("server", "chat").is_none());
    assert!(saved.outbox("server", "one", "chat").is_none());
    assert!(saved.outbox("server", "two", "chat").is_some());
    let theirs = ComposerDraft::unsent("On another route".into(), false, &[], "");
    saved.save_chat(&other, "chat", &theirs);
    saved.checkpoint().await?;
    drop(saved);
    worker.await?;
    let (current, worker) = Drafts::load(temp.path())?;
    current.adopt_chats(&home, Some("one"), &prefs);
    assert_eq!(current.chat(&key, "chat").as_ref(), Some(&note));
    assert_eq!(current.chat(&other, "chat").as_ref(), Some(&theirs));
    assert_eq!(current.outbox(&key, "one", "chat"), Some(outgoing));
    assert!(current.outbox(&other, "one", "chat").is_none());
    assert!(current.outbox(&key, "two", "chat").is_none());
    drop(current);
    worker.await?;
    Ok(())
}

fn note(text: &str) -> crate::launch::LaunchDraft {
    serde_json::from_value(json!({"text":text})).unwrap()
}

#[tokio::test]
async fn an_unqualified_new_chat_requires_confirmation_but_prior_submissions_keep_their_routes()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let first = owner(Route::Direct("http://127.0.0.1:1234".into()), "one");
    let alternate = owner(Route::Direct("http://localhost:1234".into()), "one");
    let mut prefs = Preferences::default();
    for identity in [&first, &alternate] {
        prefs
            .servers
            .insert(identity.state_key(), Default::default());
        let launch = note("pending");
        store.save_launcher("server", None, Some(launch.clone()));
        assert!(store.begin_pending(
            "server",
            &identity.pending_scope(),
            uuid::Uuid::new_v4(),
            &launch
        ));
    }
    store.save_launcher("server", None, Some(note("old unsent prompt")));
    for identity in [&first, &alternate] {
        store.adopt_chats(identity, Some("one"), &prefs);
        assert_eq!(
            store
                .pending_ids(&identity.chat_storage(), &identity.pending_scope())
                .len(),
            1
        );
        assert!(store.launcher(&identity.chat_storage(), None).is_none());
    }
    assert!(store.has_legacy_home("server"));
    let request = store.legacy_home(&first).unwrap();
    assert!(!store.recover_home(&alternate, request));
    let request = store.legacy_home(&first).unwrap();
    store.save_launcher(&first.chat_storage(), None, Some(note("current")));
    assert!(!store.recover_home(&first, request));
    assert!(store.legacy_home(&first).is_none());
    let request = store.legacy_home(&alternate).unwrap();
    store.save_launcher("server", None, Some(note("changed")));
    assert!(!store.recover_home(&alternate, request));
    assert!(store.recover_home(&alternate, store.legacy_home(&alternate).unwrap()));
    assert!(!store.has_legacy_home("server"));
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (reopened, writer) = Drafts::load(temp.path())?;
    assert_eq!(
        reopened.launcher(&first.chat_storage(), None).unwrap().text,
        "current"
    );
    assert_eq!(
        reopened
            .launcher(&alternate.chat_storage(), None)
            .unwrap()
            .text,
        "changed"
    );
    assert!(reopened.launcher("server", None).is_none());
    drop(reopened);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn the_verified_development_owner_keeps_its_old_home_and_does_not_replace_a_new_draft()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let original = owner(Route::Development, "one");
    store.save_launcher("server", None, Some(note("before")));
    store.adopt_chats(&original, Some("one"), &Preferences::default());
    assert_eq!(
        store.launcher(&original.chat_storage(), None).unwrap().text,
        "before"
    );
    assert!(!store.has_legacy_home("server"));
    store.save_launcher("server", None, Some(note("from older installation")));
    store.adopt_chats(&original, Some("one"), &Preferences::default());
    assert_eq!(
        store.launcher(&original.chat_storage(), None).unwrap().text,
        "before"
    );
    assert_eq!(
        store.launcher("server", None).unwrap().text,
        "from older installation"
    );
    drop(store);
    writer.await?;
    Ok(())
}
