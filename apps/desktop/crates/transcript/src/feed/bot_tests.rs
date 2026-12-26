use super::*;
use crate::{
    rows::{self, Disclosure, Kind, Line},
    tests::{assistant, page, patch},
};
use serde_json::json;

fn message(sequence: u64, text: &str) -> Value {
    json!({
        "id":format!("message-{sequence}"), "sessionId":"chat", "sequence":sequence,
        "sender":"bot", "text":text, "createdAt":"2026-01-01T00:00:00Z"
    })
}

fn conversation(messages: Vec<Value>, more: bool, working: bool) -> bot_history::Page {
    serde_json::from_value(json!({"messages":messages,"hasMore":more,"working":working})).unwrap()
}

fn posted(id: u64, message: Value) -> Event {
    Event {
        id,
        previous_event_id: Some(id - 1),
        subject_id: "CHAT".into(),
        kind: "bot.message".into(),
        payload: json!({"message":message}),
        ..Event::default()
    }
}

fn session() -> Session {
    let mut bot = bot_history::Log::default();
    bot.newest("chat", conversation(vec![message(5, "first")], true, true))
        .unwrap();
    let mut session = Session {
        bot: Some(bot),
        ..Session::default()
    };
    let mut turn = assistant("turn", 80);
    turn["startedAt"] = "2026-01-01T00:00:00Z".into();
    session.install(page(vec![turn], 120, Some("transcript-80")));
    session
}

#[test]
fn bot_previews_capture_only_confirmed_conversation_messages() {
    let mut session = session();
    session.capture = true;
    let mut private = assistant("context", 81);
    private["sessionId"] = "chat".into();
    private["text"] = "private agent work".into();
    private["isGenerating"] = false.into();
    session.install(page(vec![private], 121, None));
    let preview = session.preview.as_ref().unwrap();
    assert_eq!(preview.messages.len(), 1);
    assert_eq!(&*preview.messages[0].text, "first");
    assert!(!preview.messages[0].user);
    session.history_update();
    assert!(session.preview.is_none());
    session
        .apply(posted(122, message(6, "[second](file:///private)")))
        .unwrap();
    let preview = session.preview.as_ref().unwrap();
    assert_eq!(preview.messages.len(), 2);
    assert_eq!(&*preview.messages[1].text, "second");
}

#[test]
fn mismatched_bot_pages_invalidate_local_previews() {
    let mut session = session();
    let mut wrong = message(6, "elsewhere");
    wrong["sessionId"] = "other".into();
    let error = session
        .bot
        .as_mut()
        .unwrap()
        .newest("chat", conversation(vec![wrong], false, false))
        .unwrap_err();
    assert!(matches!(
        session.load_failure(error),
        Update::ForgetSnapshot(cache::Revocation::Chat)
    ));
}

#[tokio::test]
async fn replay_uses_session_revisions_but_older_pages_use_message_sequences() {
    let (tx, rx) = async_channel::bounded(8);
    let mut session = session();
    session.apply(posted(121, message(5, "first"))).unwrap();
    session.apply(posted(122, message(6, "second"))).unwrap();
    session
        .apply(posted(122, message(6, "old replay")))
        .unwrap();
    let request = Request::Older("5".into());
    let older = conversation(vec![message(4, "older")], false, false);
    session
        .finish(&request, Ok(Loaded::Conversation("chat".into(), older)))
        .unwrap();
    session.publish(&tx).await.unwrap();
    let Update::Conversation(context, log, _) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(session.cursor, 122);
    assert_eq!(context.before.as_deref(), Some("transcript-80"));
    assert!(log.messages.before.is_none());
    assert!(log.working);
    let lines = rows::bot_timeline(&log.messages, &context, &Disclosure::default(), true);
    let text: Vec<_> = lines
        .iter()
        .filter_map(Line::message)
        .filter_map(|row| row.text())
        .collect();
    assert_eq!(text, ["older", "first", "second"]);
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(rx.is_empty());
}

#[test]
fn live_message_errors_leave_both_cursors_unchanged() {
    let mut session = session();
    let mut wrong = message(6, "other");
    wrong["sessionId"] = "other".into();
    for event in [
        posted(121, wrong),
        posted(121, message(8, "gap")),
        posted(123, message(6, "missed")),
    ] {
        assert!(session.apply(event).is_err());
        assert_eq!(session.cursor, 120);
        assert_eq!(session.bot.as_ref().unwrap().latest(), Some(5));
    }
    session.apply(posted(121, message(5, "revised"))).unwrap();
    let log = session.bot.unwrap();
    assert_eq!(log.messages.turns.len(), 1);
    assert_eq!(log.messages.turns[0].response().unwrap().1.text, "revised");
}

#[test]
fn reconnect_merges_overlap_and_discards_obsolete_pages_after_a_gap() {
    let mut session = session();
    let log = session.bot.as_mut().unwrap();
    log.older(
        "chat",
        "5",
        conversation(vec![message(4, "four")], true, false),
    )
    .unwrap();
    log.newest(
        "chat",
        conversation(vec![message(6, "six"), message(5, "five")], true, false),
    )
    .unwrap();
    assert_eq!(log.messages.before.as_deref(), Some("4"));
    assert_eq!(log.messages.turns.len(), 3);
    assert!(!log.working);
    log.newest("chat", conversation(vec![message(10, "ten")], true, true))
        .unwrap();
    assert!(
        !log.older(
            "chat",
            "4",
            conversation(vec![message(3, "stale")], false, false)
        )
        .unwrap()
    );
    assert!(
        log.older(
            "chat",
            "10",
            conversation(vec![message(10, "repeat")], true, false)
        )
        .is_err()
    );
    assert_eq!(log.messages.before.as_deref(), Some("10"));
    assert_eq!(log.messages.turns.len(), 1);
    assert_eq!(log.latest(), Some(10));
    assert!(log.working);
}

#[test]
fn private_streaming_text_only_changes_bot_activity_and_stays_visible_in_full_transcript() {
    let mut bot = session();
    let mut chat = Session::default();
    let mut turn = assistant("turn", 80);
    turn["startedAt"] = "2026-01-01T00:00:00Z".into();
    chat.install(page(vec![turn], 120, None));
    for session in [&mut bot, &mut chat] {
        session
            .apply(Event {
                id: 121,
                previous_event_id: Some(120),
                subject_id: "chat".into(),
                kind: "session.output".into(),
                payload: patch("private", 81, "draft", 0, 5),
                ..Event::default()
            })
            .unwrap();
    }
    let log = bot.bot.unwrap();
    assert!(log.writing);
    assert!(bot.history.turns[0].blocks.is_empty());
    let disclosure = Disclosure::default();
    let lines = rows::bot_timeline(&log.messages, &bot.history, &disclosure, true);
    assert!(matches!(lines[0].message().unwrap().kind, Kind::Older));
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[1].message().unwrap().text(), Some("first"));
    for lines in [
        rows::timeline(&chat.history, &disclosure),
        rows::archive(&chat.history, &disclosure),
    ] {
        assert!(
            lines
                .iter()
                .filter_map(Line::message)
                .any(|row| row.text() == Some("draft"))
        );
    }
}

#[test]
fn bot_previews_exclude_notices_typing_and_event_payloads() {
    let mut user = message(1, "hello");
    user["sender"] = "user".into();
    let mut notice = message(2, "server notice");
    notice["sender"] = "notice".into();
    let mut bot = bot_history::Log::default();
    bot.newest(
        "chat",
        conversation(
            vec![
                user,
                notice,
                message(3, "<codevisor-event>private</codevisor-event>"),
                message(4, "**delivered**"),
            ],
            false,
            true,
        ),
    )
    .unwrap();
    bot.writing = true;
    let preview = cache::Snapshot::conversation(&bot, 2);
    let shown: Vec<_> = preview
        .messages
        .iter()
        .map(|m| (m.user, &*m.text))
        .collect();
    assert_eq!(shown, [(true, "hello"), (false, "delivered")]);
    bot.newest("chat", conversation(Vec::new(), false, false))
        .unwrap();
    assert!(cache::Snapshot::conversation(&bot, 3).messages.is_empty());
}
