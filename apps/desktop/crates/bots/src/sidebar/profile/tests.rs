use super::*;

#[tokio::test]
async fn profile_orders_writes_and_resets_even_for_machines_no_longer_open() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(FILE);
    let other_file = dir.path().join("profile.json");
    fs::write(&other_file, "untouched").unwrap();
    let (queue, commands) = mpsc::unbounded_channel();
    let a = Profile {
        machine: "../alpha/server".into(),
        queue: queue.clone(),
    };
    let b = Profile {
        machine: "beta".into(),
        queue: queue.clone(),
    };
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
    queue.send(Command::Flush(reply)).unwrap();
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
    let (reply, done) = oneshot::channel();
    queue
        .send(Command::Reset(Some("beta".into()), reply))
        .unwrap();
    done.await.unwrap().unwrap();
    assert!(b.read().await.unwrap().last_bot_id.is_none());
    assert!(a.read().await.unwrap().archived_expanded);
    drop((a, b, queue));
    worker.await.unwrap();

    let (queue, commands) = mpsc::unbounded_channel();
    let worker = tokio::spawn(run(dir.path().to_owned(), commands));
    let restored = Profile {
        machine: "../alpha/server".into(),
        queue: queue.clone(),
    };
    assert!(restored.read().await.unwrap() == prefs);
    let removed = Profile {
        machine: "beta".into(),
        queue: queue.clone(),
    };
    assert!(removed.read().await.unwrap() == Preferences::default());
    drop((restored, removed));
    let (reply, done) = oneshot::channel();
    queue.send(Command::Reset(None, reply)).unwrap();
    done.await.unwrap().unwrap();
    drop(queue);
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
    let a = Profile {
        machine: "a".into(),
        queue: queue.clone(),
    };
    a.save(&Preferences::default());
    let (reply, done) = oneshot::channel();
    queue.send(Command::Reset(Some("a".into()), reply)).unwrap();
    assert!(done.await.unwrap().is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "{truncated");
    let (reply, done) = oneshot::channel();
    queue.send(Command::Reset(None, reply)).unwrap();
    done.await.unwrap().unwrap();
    assert!(!path.exists());
    drop((a, queue));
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
    assert_eq!(machines["b"].last_bot_id.as_deref(), Some("abc"));
    assert!(
        machines["b"]
            .collapsed
            .contains(&Uuid::from_u128(0xaaaaaaaa_bbbb_cccc_dddd_eeeeeeeeeeee))
    );
    assert!(!machines["b"].archived_expanded);
    assert!(machines["c"].archived_expanded);
}
