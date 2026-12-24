use super::*;

#[tokio::test]
async fn profile_orders_writes_and_resets_even_for_machines_no_longer_open() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(FILE);
    let other_file = dir.path().join("profile.json");
    fs::write(&other_file, "untouched").unwrap();
    let (queue, commands) = mpsc::unbounded_channel();
    let writer = Writer::new(queue);
    let a = writer.open("../alpha/server");
    let b = writer.open("beta");
    let section = Uuid::from_u128(22);
    let worker = tokio::spawn(run(dir.path().to_owned(), commands));

    let mut prefs = Preferences {
        last_bot_id: Some("bot-a".into()),
        ..Default::default()
    };
    a.save(&prefs);
    b.save(&Preferences {
        last_bot_id: Some("bot-b".into()),
        ..Default::default()
    });
    prefs.archived_expanded = true;
    prefs.collapsed.insert(section);
    a.save(&prefs);
    let (reply, done) = oneshot::channel();
    writer.queue.send(Command::Flush(reply)).unwrap();
    done.await.unwrap().unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        saved["../alpha/server"],
        serde_json::json!({
            "collapsed":[section], "archivedExpanded":true,"lastBotId":"bot-a"
        })
    );
    assert_eq!(saved["beta"]["archivedExpanded"], false);

    b.save(&prefs);
    let delayed = b.read();
    writer.reset(Some("beta")).await.unwrap().unwrap();
    let reopened = writer.open("beta");
    let stale = delayed.await.unwrap();
    assert!(stale == prefs);
    assert!(!b.is_current());
    b.save(&stale);
    assert!(reopened.read().await.unwrap().last_bot_id.is_none());
    assert!(a.is_current());
    assert!(a.read().await.unwrap().archived_expanded);
    drop((a, b, reopened, writer));
    worker.await.unwrap();

    let (queue, commands) = mpsc::unbounded_channel();
    let worker = tokio::spawn(run(dir.path().to_owned(), commands));
    let writer = Writer::new(queue);
    let restored = writer.open("../alpha/server");
    assert!(restored.read().await.unwrap() == prefs);
    let removed = writer.open("beta");
    assert!(removed.read().await.unwrap() == Preferences::default());
    writer.reset(None).await.unwrap().unwrap();
    restored.save(&prefs);
    removed.save(&prefs);
    drop((restored, removed, writer));
    worker.await.unwrap();
    assert!(!path.exists());
    assert_eq!(fs::read_to_string(other_file).unwrap(), "untouched");
}

#[tokio::test]
async fn failed_load_cannot_overwrite_existing_preferences_and_reset_all_still_works() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(FILE);
    fs::write(&path, "{truncated").unwrap();
    let (queue, commands) = mpsc::unbounded_channel();
    let worker = tokio::spawn(run(dir.path().to_owned(), commands));
    let writer = Writer::new(queue);
    let a = writer.open("a");
    a.save(&Preferences::default());
    writer
        .queue
        .send(Command::Favorite(favorites::Edit::new("other", true)))
        .unwrap();
    assert!(writer.reset(Some("a")).await.unwrap().is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "{truncated");
    writer.reset(None).await.unwrap().unwrap();
    assert!(!path.exists());
    drop((a, writer));
    worker.await.unwrap();
}

#[test]
fn malformed_machine_does_not_discard_other_machines_preferences() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(FILE);
    fs::write(
        file,
        r#"{
        "a":{"collapsed":["invalid"]},
        "b":{"collapsed":["AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"], "lastBotId":"abc"},
        "c":{"archivedExpanded":true}
    }"#,
    )
    .unwrap();
    let machines = load(dir.path()).unwrap();
    assert!(!machines.contains_key("a"));
    assert_eq!(machines["b"].sidebar.last_bot_id.as_deref(), Some("abc"));
    assert!(
        machines["b"]
            .sidebar
            .collapsed
            .contains(&Uuid::from_u128(0xaaaaaaaa_bbbb_cccc_dddd_eeeeeeeeeeee))
    );
    assert!(!machines["b"].sidebar.archived_expanded);
    assert!(machines["c"].sidebar.archived_expanded);
}

#[test]
fn machine_favorites_survive_sidebar_writes_and_respect_profile_resets() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store {
        directory: dir.path().to_owned(),
        machines: None,
        dirty: false,
    };
    let favorite = |id: &str, enabled| Command::Favorite(favorites::Edit::new(id, enabled));
    store.apply(favorite("z", true));
    store.apply(favorite("sandbox:a", true));
    store.apply(favorite("a", true));
    store.apply(Command::Save(
        "z".into(),
        Preferences {
            last_bot_id: Some("chat".into()),
            ..Default::default()
        },
    ));
    store.flush().unwrap();
    let saved = load(dir.path()).unwrap();
    assert_eq!(favorites::ordered(&saved), ["z", "sandbox:a", "a"]);
    assert_eq!(saved["z"].sidebar.last_bot_id.as_deref(), Some("chat"));

    store.apply(Command::Save(
        "sandbox:a".into(),
        Preferences {
            last_bot_id: Some("a|chat".into()),
            ..Default::default()
        },
    ));
    store.apply(favorite("z", false));
    store.apply(favorite("b", true));
    store.reset(Some("a".into())).unwrap();
    let saved = load(dir.path()).unwrap();
    assert_eq!(favorites::ordered(&saved), ["sandbox:a", "b"]);
    assert!(saved["sandbox:a"].sidebar.last_bot_id.is_none());
    assert_eq!(saved["z"].sidebar.last_bot_id.as_deref(), Some("chat"));
    store.reset(Some("sandbox:a".into())).unwrap();
    assert_eq!(favorites::ordered(&load(dir.path()).unwrap()), ["b"]);
    store.reset(None).unwrap();
    assert!(load(dir.path()).unwrap().is_empty());
}
