use super::*;
use crate::{model::History, render::MessageStyle, rows::Disclosure};
use serde_json::{Value, json};
use std::sync::Arc;

fn message(sequence: u64, sender: &str, text: &str) -> Value {
    json!({
        "id":format!("id-{sequence}"),"sessionId":"chat","sequence":sequence,
        "createdAt":"2026-01-01T00:00:00Z","sender":sender,"text":text
    })
}

fn log(messages: Vec<Value>, working: bool) -> Log {
    let page = serde_json::from_value(json!({
        "messages":messages,"hasMore":false,"working":working
    }))
    .unwrap();
    let mut log = Log::default();
    log.newest("CHAT", page).unwrap();
    log
}

#[test]
fn pending_bubbles_keep_send_order_until_confirmed_and_disappear_in_archives() {
    let mut log = log(
        vec![message(1, "user", "sent"), message(2, "bot", "reply")],
        true,
    );
    let pending = |id: &str, delivery| BotPending {
        id: id.into(),
        text: id.into(),
        after_sequence: Some(1),
        delivery,
        ..BotPending::default()
    };
    let mut outbox = Outbox::default();
    outbox.sync(
        "chat",
        vec![
            pending("ID-1", None),
            pending("ID-3", Some(BotDelivery::Sending)),
            pending("ID-4", Some(BotDelivery::Failed("offline".into()))),
        ],
    );
    let context = History::default();
    let disclosure = Disclosure::default();
    let rows = log.rows(&context, &disclosure, Some(&outbox), false);
    let messages: Vec<_> = rows.iter().filter_map(Line::message).collect();
    let mut theme = gpui_component::Theme::default();
    theme.foreground = gpui::black();
    let ink = |row: &Row| MessageStyle::for_row(row).foreground(&theme);
    assert_eq!(
        messages
            .iter()
            .filter_map(|row| row.text())
            .collect::<Vec<_>>(),
        ["sent", "ID-3", "ID-4", "reply"]
    );
    for message in &messages[..3] {
        assert_eq!(ink(message), gpui::white());
    }
    assert_eq!(ink(messages[3]), theme.foreground);
    assert_eq!(
        messages[1].turn.bubble.as_ref().unwrap().delivery,
        Some(BotDelivery::Sending)
    );
    assert_eq!(
        messages[2].turn.bubble.as_ref().unwrap().delivery,
        Some(BotDelivery::Failed("offline".into()))
    );
    assert!(matches!(rows.last(), Some(Line::BotTyping)));
    let archive = log.rows(&context, &disclosure, Some(&outbox), true);
    assert_eq!(archive.len(), 2);
    assert_eq!(ink(archive[0].message().unwrap()), gpui::white());
    assert_eq!(archive[1].message().unwrap().text(), Some("reply"));

    log.posted(
        "chat",
        serde_json::from_value(message(3, "user", "confirmed")).unwrap(),
    )
    .unwrap();
    let rows = log.rows(&context, &disclosure, Some(&outbox), false);
    let confirmed = rows
        .iter()
        .filter_map(Line::message)
        .filter(|row| row.turn.item.id == "id-3")
        .collect::<Vec<_>>();
    assert_eq!(confirmed.len(), 1);
    assert_eq!(confirmed[0].text(), Some("confirmed"));
    assert_eq!(ink(confirmed[0]), gpui::white());
    assert!(
        confirmed[0]
            .turn
            .bubble
            .as_ref()
            .unwrap()
            .delivery
            .is_none()
    );
}

#[test]
fn stop_detail_replaces_only_trailing_notices_and_never_shows_private_output() {
    let log = log(
        vec![
            message(1, "notice", "earlier"),
            message(2, "bot", "visible"),
            message(3, "notice", "stopped"),
        ],
        false,
    );
    let mut context = History::default();
    let disclosure = Disclosure::default();
    let rows = log.rows(&context, &disclosure, None, false);
    assert_eq!(rows[2].message().unwrap().kind, Kind::Notice);
    context.turns.push(Arc::new(Turn::new(Item {
        id: "turn".into(),
        role: "assistant".into(),
        text: "private".into(),
        stop_detail: Some("stopped".into()),
        ..Item::default()
    })));
    let rows = log.rows(&context, &disclosure, None, false);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].message().unwrap().text(), Some("earlier"));
    assert_eq!(rows[1].message().unwrap().text(), Some("visible"));
    assert_eq!(rows[2].message().unwrap().kind, Kind::Error);
    assert_eq!(rows[2].message().unwrap().text(), Some("stopped"));
}

#[test]
fn bot_media_keeps_attachment_only_replies_and_deduplicates_inline_references() {
    let file = json!({"fileId":"photo","name":"photo.png","mimeType":"image/png","kind":"image","sizeBytes":32});
    let mut image = message(1, "bot", "");
    image["attachments"] = json!([file]);
    let mut mixed = message(
        2,
        "bot",
        "Hello\n\n![one](https://attachments.codevisor.invalid/photo)\n\n![two](https://attachments.codevisor.invalid/photo)",
    );
    mixed["attachments"] = json!([file]);
    let log = log(vec![image, mixed], false);
    let rows = log.rows(&History::default(), &Disclosure::default(), None, false);
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].message().unwrap().text(), Some("photo.png"));
    assert_eq!(rows[1].message().unwrap().text(), Some("Hello"));
    assert_eq!(rows[2].message().unwrap().text(), Some("photo.png"));
    assert!(Layout::at(&rows, 0).unwrap().timestamp.is_some());
    assert!(Layout::at(&rows, 1).unwrap().timestamp.is_none());
    assert!(Layout::at(&rows, 2).unwrap().tail);
}
