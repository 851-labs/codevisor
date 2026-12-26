use super::*;

fn paste(text: &str) -> Command {
    Command::Paste {
        text: text.into(),
        confirmed: false,
    }
}

#[tokio::test]
async fn ready_is_not_a_replay_boundary_and_split_mode_changes_precede_offline_input() {
    let (mut engine, events) = setup();
    engine.output(b"\x1b[?2004h", false, false).await.unwrap();
    engine.command(paste("echo a\necho b")).await.unwrap();
    engine.replay.live = 4;
    engine.restoring = Some(Instant::now() + Duration::from_secs(20));
    frame(&mut engine, r#"{"type":"ready","protocol":2,"seq":0}"#).await;
    frame(
        &mut engine,
        r#"{"type":"size","seq":0,"cols":80,"rows":24}"#,
    )
    .await;
    frame(
        &mut engine,
        r#"{"type":"output","seq":2,"data":"\u001b[?200"}"#,
    )
    .await;
    assert!(engine.restoring.is_some() && events.is_empty());
    engine.command(Command::Input("\r".into())).await.unwrap();
    frame(&mut engine, r#"{"type":"output","seq":3,"data":"4l"}"#).await;
    assert!(engine.restoring.is_none());
    assert!(!engine.screen.mode().contains(TermMode::BRACKETED_PASTE));
    assert!(matches!(events.try_recv(), Ok(Update::Status(None))));
    assert!(matches!(events.try_recv(), Ok(Update::PasteInterrupted)));
    assert!(events.is_empty());
    let retry = engine.outbox.attach(Some(true));
    assert!(
        retry
            .messages
            .iter()
            .all(|m| !m.to_text().unwrap().contains("input"))
    );
}

#[tokio::test]
async fn replayed_reset_uses_the_recovered_bracketed_mode() {
    let (mut engine, events) = setup();
    engine.output(b"\x1b[?2004h", false, false).await.unwrap();
    engine.command(paste("one\ntwo")).await.unwrap();
    engine.replay.live = 4;
    engine.restoring = Some(Instant::now() + Duration::from_secs(20));
    frame(&mut engine, r#"{"type":"ready","protocol":2,"seq":0}"#).await;
    frame(
        &mut engine,
        r#"{"type":"output","seq":5,"reset":true,"data":"\u001b[?2004h"}"#,
    )
    .await;
    assert!(matches!(events.try_recv(), Ok(Update::Status(None))));
    assert!(events.is_empty());
    let retry = engine.outbox.attach(Some(true));
    let first: serde_json::Value =
        serde_json::from_str(retry.messages[0].to_text().unwrap()).unwrap();
    assert_eq!(first["data"], "\x1b[200~one\ntwo\x1b[201~");
}

#[tokio::test]
async fn going_read_only_retires_pending_and_unsent_input() {
    let (mut engine, _) = setup();
    engine.outbox.prepare(Outbound::Input("sent".into()), true);
    engine.command(paste("unsent")).await.unwrap();
    engine
        .command(Command::FirstInput("deferred".into()))
        .await
        .unwrap();
    engine.command(Command::ReadOnly(true)).await.unwrap();
    engine.command(Command::ReadOnly(false)).await.unwrap();
    assert!(engine.first_input.is_none());
    let attach = engine.outbox.attach(Some(false));
    assert_eq!(attach.messages.len(), 1);
    assert!(attach.messages[0].to_text().unwrap().contains("resize"));
}

#[tokio::test]
async fn direct_sign_in_cannot_replay_pasted_data_without_a_history_cursor() {
    let (mut engine, events) = setup();
    engine.session = Session::managed(
        Client::new("http://localhost", None).unwrap(),
        desktop_core::HarnessTerminal::SignIn {
            key: None,
            terminal_id: "login".into(),
        },
    );
    engine.output(b"\x1b[?2004h", false, false).await.unwrap();
    engine.command(paste("one\ntwo")).await.unwrap();
    engine.command(Command::Input("\r".into())).await.unwrap();
    engine.replay.live = 1;
    engine.restoring = Some(Instant::now() + Duration::from_secs(20));
    engine.resume_input().await.unwrap();
    assert!(matches!(events.try_recv(), Ok(Update::Status(None))));
    assert!(matches!(events.try_recv(), Ok(Update::PasteInterrupted)));
    assert!(
        engine
            .outbox
            .attach(Some(true))
            .messages
            .iter()
            .all(|m| !m.to_text().unwrap().contains("input"))
    );
}
