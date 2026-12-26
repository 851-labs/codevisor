use super::*;
use crate::tests::viewport;
use desktop_core::Client;
use tokio_tungstenite::tungstenite::Message;

fn setup() -> (Engine, Receiver<Update>) {
    let (updates, events) = async_channel::bounded(8);
    let client = Client::new("http://localhost", None).unwrap();
    let engine = Engine::new(
        Session::new(client, "terminal".into(), "/".into()),
        viewport(),
        updates,
    );
    (engine, events)
}

#[tokio::test]
async fn long_replay_preserves_split_utf8_and_publishes_only_the_final_title() {
    let (mut engine, events) = setup();
    let mut data = b"\x1b]2;previous\x07".to_vec();
    data.resize(65535, 0);
    data.extend_from_slice("界\x1b]2;current\x07".as_bytes());
    engine.output(&data, true, true).await.unwrap();
    assert_eq!(engine.screen.snapshot().cells[0].c, '界');
    assert!(
        matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "current")
    );
    assert!(events.is_empty());
}

#[tokio::test]
async fn delivers_snapshot_title_and_exit_even_when_exit_shares_the_snapshot_sequence() {
    let (mut engine, events) = setup();
    for json in [
        r#"{"type":"ready","protocol":2,"seq":0}"#,
        r#"{"type":"output","data":"\u001b]2;build\u0007done","reset":true,"seq":9}"#,
        r#"{"type":"exit","seq":9,"exitCode":17}"#,
    ] {
        let frame = Frame::decode(Message::text(json)).unwrap();
        engine.receive(Received::Frame(frame)).await.unwrap();
    }
    assert!(
        matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "build")
    );
    let Ok(Update::Screen(screen)) = events.try_recv() else {
        panic!()
    };
    assert_eq!(
        screen.cells.iter().take(4).map(|c| c.c).collect::<String>(),
        "done"
    );
    assert!(matches!(
        events.try_recv(),
        Ok(Update::Event(TerminalEvent::Exited(17)))
    ));
    assert!(matches!(engine.link, Link::Stopped));
}

async fn frame(engine: &mut Engine, json: &'static str) {
    let frame = Frame::decode(Message::text(json)).unwrap();
    engine.receive(Received::Frame(frame)).await.unwrap();
}

#[tokio::test]
async fn restoring_publishes_a_single_completed_history_before_running_the_first_command() {
    let (mut engine, events) = setup();
    engine.replay.live = 3;
    engine
        .command(Command::FirstInput("hello\r".into()))
        .await
        .unwrap();
    frame(
        &mut engine,
        r#"{"type":"output","seq":1,"data":"\u001b]2;old\u0007one"}"#,
    )
    .await;
    assert!(events.is_empty());
    frame(&mut engine, r#"{"type":"size","seq":0,"cols":10,"rows":3}"#).await;
    frame(
        &mut engine,
        r#"{"type":"output","seq":2,"data":"\u001b]2;now\u0007two"}"#,
    )
    .await;
    assert!(
        matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "now")
    );
    assert_eq!(engine.screen.snapshot().cells[5].c, 'o');
    assert_eq!(engine.outbox.attach(Some(false)).messages.len(), 1);

    for message in [
        r#"{"type":"output","seq":4,"data":"$ "}"#,
        r#"{"type":"output","seq":5,"data":"echo"}"#,
    ] {
        frame(&mut engine, message).await;
    }
    let queued = engine.outbox.attach(Some(false)).messages;
    assert_eq!(queued.len(), 2);
    let sent: serde_json::Value = serde_json::from_str(queued[0].to_text().unwrap()).unwrap();
    assert_eq!(sent["data"], "hello\r");
}

#[tokio::test]
async fn reset_replaces_an_incomplete_replay_without_publishing_superseded_titles() {
    let (mut engine, events) = setup();
    engine.replay.live = 5;
    frame(
        &mut engine,
        r#"{"type":"output","seq":1,"data":"\u001b]2;stale\u0007old"}"#,
    )
    .await;
    frame(
        &mut engine,
        r#"{"type":"output","seq":8,"reset":true,"data":"\u001b]2;current\u0007new"}"#,
    )
    .await;
    assert!(
        matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "current")
    );
    assert!(events.is_empty());
    assert_eq!(engine.screen.snapshot().cells[0].c, 'n');
}

#[tokio::test]
async fn interrupted_restore_flushes_history_before_the_error_or_final_frame() {
    for exit in [false, true] {
        let (mut engine, events) = setup();
        engine.replay.live = 9;
        frame(
            &mut engine,
            r#"{"type":"output","seq":3,"data":"\u001b]2;history\u0007abc\u0007"}"#,
        )
        .await;
        assert!(events.is_empty());
        let message = if exit {
            r#"{"type":"exit","seq":3,"exitCode":0}"#
        } else {
            r#"{"type":"error","seq":0,"message":"disconnected"}"#
        };
        frame(&mut engine, message).await;
        assert_eq!(engine.replay.last, 3);
        assert!(
            matches!(events.try_recv(), Ok(Update::Event(TerminalEvent::Title(title))) if title == "history")
        );
        if exit {
            assert!(matches!(events.try_recv(), Ok(Update::Screen(s)) if s.cells[2].c == 'c'));
            assert!(matches!(
                events.try_recv(),
                Ok(Update::Event(TerminalEvent::Exited(0)))
            ));
        } else {
            assert!(
                matches!(events.try_recv(), Ok(Update::Status(Some(s))) if s == "disconnected")
            );
            frame(&mut engine, r#"{"type":"output","seq":9,"data":"d"}"#).await;
            assert_eq!(engine.screen.snapshot().cells[3].c, 'd');
        }
        assert!(events.is_empty());
    }
}

#[tokio::test]
async fn showing_a_hidden_split_does_not_recapture_the_pty_or_clipboard_until_focused() {
    let (mut engine, events) = setup();
    let copy = b"\x1b]52;c;YQ==\x07";
    engine.command(Command::Focus(true)).await.unwrap();
    engine.command(Command::Visible(false)).await.unwrap();
    engine.command(Command::Focus(true)).await.unwrap();
    engine.command(Command::Visible(true)).await.unwrap();
    engine.output(copy, false, false).await.unwrap();
    assert!(events.is_empty());
    assert!(engine.outbox.ready().is_none());

    engine.command(Command::Focus(true)).await.unwrap();
    engine.output(copy, false, false).await.unwrap();
    assert!(
        matches!(events.try_recv(), Ok(Update::Clipboard(ClipboardType::Clipboard, text)) if text == "a")
    );
    assert!(matches!(engine.outbox.ready(), Some(Outbound::Focus)));
}

#[tokio::test]
async fn osc52_selection_never_overwrites_the_system_clipboard() {
    let (mut engine, events) = setup();
    engine.command(Command::Focus(true)).await.unwrap();
    let data = b"\x1b]52;p;YQ==\x07\x1b]52;p;?\x07";
    engine.output(data, true, false).await.unwrap();
    assert!(events.is_empty());
    engine.output(data, false, false).await.unwrap();
    assert!(
        matches!(events.try_recv(), Ok(Update::Clipboard(ClipboardType::Selection, text)) if text == "a")
    );
    let Ok(Update::ClipboardRead(request)) = events.try_recv() else {
        panic!()
    };
    assert_eq!(request.target, ClipboardType::Selection);
    assert_eq!((request.encode)("new"), "\x1b]52;p;bmV3\x07");
    assert!(events.is_empty());
}

#[tokio::test]
async fn read_only_keeps_output_and_local_copy_but_blocks_paste_mouse_and_clipboard_queries() {
    let (mut engine, events) = setup();
    engine.command(Command::Focus(true)).await.unwrap();
    engine.command(Command::ReadOnly(true)).await.unwrap();
    engine
        .output(b"still live\x1b]52;c;?\x07\x1b]52;c;YQ==\x07", false, false)
        .await
        .unwrap();
    engine
        .command(Command::Local(Local::SelectAll))
        .await
        .unwrap();
    for blocked in [
        Command::Input("ignored".into()),
        Command::Mouse("\x1b[<0;1;1M".into()),
        Command::Paste {
            text: "ignored".into(),
            confirmed: true,
        },
        Command::Clear,
    ] {
        engine.command(blocked).await.unwrap();
    }
    engine
        .command(Command::Copy(ClipboardType::Clipboard))
        .await
        .unwrap();
    assert!(
        matches!(events.try_recv(), Ok(Update::Copy(ClipboardType::Clipboard, text)) if text.trim() == "still live")
    );
    engine
        .command(Command::Copy(ClipboardType::Selection))
        .await
        .unwrap();
    assert!(
        matches!(events.try_recv(), Ok(Update::Copy(ClipboardType::Selection, text)) if text.trim() == "still live")
    );
    assert!(events.is_empty());
    let frames = engine.outbox.attach(Some(false)).messages;
    assert_eq!(frames.len(), 1);
    assert!(frames[0].to_text().unwrap().contains("resize"));

    engine.command(Command::ReadOnly(false)).await.unwrap();
    engine
        .command(Command::Input("accepted".into()))
        .await
        .unwrap();
    let frames = engine.outbox.attach(Some(false)).messages;
    assert!(
        frames
            .iter()
            .any(|msg| msg.to_text().unwrap().contains("accepted"))
    );
}

#[tokio::test]
async fn local_reset_resets_the_parser_and_modes_without_restarting_or_rewinding_the_socket() {
    let (mut engine, _) = setup();
    frame(
        &mut engine,
        r#"{"type":"output","seq":7,"data":"old\u001b[?1049h\u001b[?2004h\u001b[3;"}"#,
    )
    .await;
    engine
        .command(Command::Local(Local::SelectAll))
        .await
        .unwrap();
    engine.command(Command::Reset).await.unwrap();
    assert_eq!(engine.replay.last, 7);
    assert_eq!(engine.outbox.attach(Some(false)).messages.len(), 1);
    frame(&mut engine, r#"{"type":"output","seq":8,"data":"4H"}"#).await;
    let screen = engine.screen.snapshot();
    assert!(screen.selection.is_none());
    assert!(
        !screen
            .mode
            .intersects(TermMode::ALT_SCREEN | TermMode::BRACKETED_PASTE)
    );
    assert_eq!(screen.cells[0].c, '4');
    assert_eq!(screen.cells[1].c, 'H');
}

#[tokio::test]
async fn a_delayed_paste_uses_the_live_mode_and_never_sends_unapproved_commands_after_reset() {
    let (mut engine, _) = setup();
    let paste = |text: &str, confirmed| Command::Paste {
        text: text.into(),
        confirmed,
    };
    engine.output(b"\x1b[?2004h", false, false).await.unwrap();
    engine.command(paste("one\ntwo", false)).await.unwrap();
    engine.command(Command::Reset).await.unwrap();
    engine.command(paste("stale\npaste", false)).await.unwrap();
    engine.command(paste("text", false)).await.unwrap();
    engine.command(paste("allowed\npaste", true)).await.unwrap();
    let frames = engine.outbox.attach(Some(false)).messages;
    let input = frames
        .iter()
        .filter_map(|msg| {
            let frame: serde_json::Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            frame["data"].as_str().map(str::to_owned)
        })
        .collect::<Vec<_>>();
    assert_eq!(input, ["text", "allowed\rpaste"]);
}

#[tokio::test]
async fn changed_shell_discards_queued_keys_and_requires_an_explicit_new_session() {
    let (mut engine, events) = setup();
    engine
        .command(Command::Input("old input".into()))
        .await
        .unwrap();
    engine
        .command(Command::FirstInput("initial".into()))
        .await
        .unwrap();
    engine.failed(Changed(None).into()).await;
    assert!(matches!(
        events.try_recv(),
        Ok(Update::Changed(Changed(None)))
    ));
    engine.command(Command::ReadOnly(false)).await.unwrap();
    engine.command(Command::Reconnect).await.unwrap();
    engine
        .command(Command::Input("following".into()))
        .await
        .unwrap();
    assert!(engine.exited && engine.read_only && engine.first_input.is_none());
    assert!(matches!(engine.link, Link::Stopped));
    assert_eq!(engine.outbox.attach(Some(false)).messages.len(), 1);
}

#[tokio::test]
async fn installation_output_cannot_queue_input_or_grant_clipboard_access() {
    let (updates, _events) = async_channel::bounded(8);
    let client = Client::new("http://localhost", None).unwrap();
    let session = Session::managed(
        client,
        desktop_core::HarnessTerminal::Installation {
            key: "harness-lifecycle:h".into(),
            terminal_id: "shell".into(),
        },
    );
    let mut engine = Engine::new(session, viewport(), updates);
    for command in [
        Command::ReadOnly(false),
        Command::Focus(true),
        Command::FirstInput("initial".into()),
        Command::Input("keys".into()),
        Command::KeyReport("report".into()),
        Command::Clear,
    ] {
        engine.command(command).await.unwrap();
    }
    assert!(engine.read_only && engine.first_input.is_none());
    assert!(!engine.allows_clipboard());
    assert_eq!(engine.outbox.attach(Some(false)).messages.len(), 1);
}

mod recovery;
