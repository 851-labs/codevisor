use super::*;
use crate::{api::Item, tests::page};
use gpui::px;
use serde_json::json;

pub(super) fn client() -> Client {
    Client::new("http://localhost", None).unwrap()
}

fn item(role: &str, text: &str) -> Item {
    Item {
        id: "message".into(),
        role: role.into(),
        text: text.into(),
        session_id: "chat".into(),
        ..Item::default()
    }
}

fn snapshot(cursor: u64, items: Vec<Item>) -> Snapshot {
    let mut page = page(Vec::new(), cursor, None);
    page.items = items;
    Snapshot::capture(&page)
}

fn save(cache: &mut SessionCache, cursor: u64, text: &str) {
    let mut prompt = item("user", text);
    prompt.session_id = cache.session.to_string();
    cache.record(snapshot(cursor, vec![prompt]));
}

pub(super) fn reopen(store: &mut Connections, client: &Client, id: &str) -> SessionCache {
    let mut cache = store.session(client, id).unwrap();
    cache.restore(store, Kind::Chat);
    cache
}

fn first(cache: &SessionCache) -> Option<&str> {
    Some(&cache.display()?.snapshot.messages.first()?.text)
}

#[test]
fn only_the_registered_connection_and_same_chat_can_restore_a_display() {
    let mut store = Connections::default();
    let local = client();
    let other = client();
    assert!(store.session(&local, "chat").is_none());
    store.register(local.connection_id());
    store.register(other.connection_id());
    for invalid in ["", " ", "../chat", " chat", "chat\n"] {
        assert!(store.session(&local, invalid).is_none());
    }
    save(&mut reopen(&mut store, &local, "chat"), 5, "local prompt");

    let mut pending = store.session(&local.clone(), "chat").unwrap();
    assert!(pending.display().is_none());
    pending.restore(&mut store, Kind::Chat);
    assert_eq!(first(&pending), Some("local prompt"));
    assert!(reopen(&mut store, &local, "different").display().is_none());
    assert!(reopen(&mut store, &other, "chat").display().is_none());

    pending.record(snapshot(6, vec![item("assistant", "fresh")]));
    assert!(pending.display().is_none());
    assert_eq!(first(&reopen(&mut store, &local, "chat")), Some("fresh"));
}

#[test]
fn retiring_a_desk_or_resetting_revokes_displays_and_late_writers() {
    let mut store = Connections::default();
    let local = client();
    let other = client();
    for client in [&local, &other] {
        store.register(client.connection_id());
        save(&mut reopen(&mut store, client, "chat"), 1, "before");
    }
    let mut old = reopen(&mut store, &local, "chat");
    let mut unaffected = reopen(&mut store, &other, "chat");
    assert_eq!(first(&old), Some("before"));
    store.retire(Some(local.connection_id()));
    assert!(old.display().is_none());
    assert_eq!(first(&unaffected), Some("before"));

    store.register(local.connection_id());
    save(&mut old, 9, "late");
    assert!(reopen(&mut store, &local, "chat").display().is_none());
    save(&mut reopen(&mut store, &local, "chat"), 1, "new owner");
    old.forget(Revocation::Connection, &mut store);
    assert_eq!(
        first(&reopen(&mut store, &local, "chat")),
        Some("new owner")
    );
    store.retire(None);
    assert!(unaffected.display().is_none());
    assert!(store.session(&local, "chat").is_none());
    store.register(other.connection_id());
    save(&mut unaffected, 10, "after reset");
    assert!(reopen(&mut store, &other, "chat").display().is_none());
}

#[test]
fn sign_out_forgets_previews_and_old_writers_but_keeps_the_independent_direct_route() {
    let local = client();
    let mut store = Connections::default();
    store.register(local.connection_id());
    save(&mut reopen(&mut store, &local, "chat"), 1, "old");
    let mut visible = reopen(&mut store, &local, "chat");
    assert_eq!(first(&visible), Some("old"));
    store.clear_previews();
    assert!(visible.display().is_none());
    let mut current = reopen(&mut store, &local, "chat");
    assert!(current.display().is_none());
    save(&mut current, 2, "current");
    save(&mut visible, 3, "late");
    assert_eq!(first(&reopen(&mut store, &local, "chat")), Some("current"));
}

#[test]
fn authentication_loss_invalidates_other_chats_and_panes_still_waiting_for_classification() {
    let local = client();
    let mut store = Connections::default();
    store.register(local.connection_id());
    let mut pending = store.session(&local, "chat").unwrap();
    save(&mut reopen(&mut store, &local, "chat"), 1, "before");
    let other = reopen(&mut store, &local, "chat");
    reopen(&mut store, &local, "denied").forget(Revocation::Connection, &mut store);
    assert!(other.display().is_none());
    assert!(store.session(&local, "chat").is_none());

    store.register(local.connection_id());
    save(&mut reopen(&mut store, &local, "chat"), 2, "after");
    pending.restore(&mut store, Kind::Chat);
    assert!(pending.display().is_none());
}

#[test]
fn late_pages_cannot_overwrite_newer_empty_or_revoked_history() {
    let local = client();
    let mut store = Connections::default();
    store.register(local.connection_id());
    let mut older = reopen(&mut store, &local, "chat");
    let mut newest = reopen(&mut store, &local, "chat");
    save(&mut newest, 8, "latest");
    save(&mut older, 7, "outdated");
    assert_eq!(first(&reopen(&mut store, &local, "chat")), Some("latest"));
    newest.record(snapshot(9, vec![]));
    save(&mut older, 8, "obsolete");
    assert!(reopen(&mut store, &local, "chat").display().is_none());
    save(&mut newest, 10, "ordinary");
    let viewing = reopen(&mut store, &local, "chat");
    assert_eq!(first(&viewing), Some("ordinary"));
    reopen(&mut store, &local, "chat").forget(Revocation::Chat, &mut store);
    assert!(viewing.display().is_none());
    save(&mut older, 11, "late after reclassification");
    assert!(reopen(&mut store, &local, "chat").display().is_none());
}

#[test]
fn eviction_keeps_recently_reopened_chats() {
    let local = client();
    let mut store = Connections::default();
    store.register(local.connection_id());
    for i in 0..MAX_SESSIONS {
        save(&mut reopen(&mut store, &local, &i.to_string()), 1, "seen");
    }
    assert_eq!(first(&reopen(&mut store, &local, "0")), Some("seen"));
    save(&mut reopen(&mut store, &local, "new"), 2, "just opened");
    assert!(reopen(&mut store, &local, "1").display().is_none());
    assert_eq!(first(&reopen(&mut store, &local, "0")), Some("seen"));
    assert_eq!(
        first(&reopen(&mut store, &local, "new")),
        Some("just opened")
    );
}

#[test]
fn snapshots_keep_only_visible_prompt_excerpts_and_settled_top_level_answer_text() {
    let excerpt = "x".repeat(80);
    let prompt = format!(
        r#"Ask <codevisor-quote role="assistant" message="private-id">{excerpt} hidden</codevisor-quote>"#
    );
    let mut answer = item(
        "assistant",
        "**Done** [report](file:///private) ![chart](data:image/png;base64,AAAA)",
    );
    answer.plan_document = Some("secret plan".into());
    answer.stop_detail = Some("private error".into());
    answer.has_details = true;
    answer.retryable = true;
    let mut items = vec![item("user", &prompt), answer];
    let mut child = item("assistant", "child");
    child.text_resource = Some(
        serde_json::from_value(json!({
            "itemId":"message","entryKey":"message:tool:id",
            "fields":[{"name":"text","encoding":"text","revision":1,"sizeBytes":10}]
        }))
        .unwrap(),
    );
    items.extend([
        child,
        Item {
            is_generating: true,
            ..item("assistant", "stream")
        },
        Item {
            phase: Some("commentary".into()),
            ..item("assistant", "work")
        },
        Item {
            origin: Some("event".into()),
            ..item("user", "notification")
        },
        Item {
            origin: Some("fork".into()),
            ..item("user", "source")
        },
        Item {
            sent_by_agent_id: Some("agent".into()),
            ..item("user", "private")
        },
        Item {
            attribution: Some(serde_json::from_value(json!({"kind":"app"})).unwrap()),
            ..item("user", "app input")
        },
        item("system", "hidden"),
    ]);
    let saved = snapshot(1, items);
    let messages = &saved.messages;
    assert_eq!(messages.len(), 2);
    assert!(messages[0].user);
    assert_eq!(&*messages[0].text, format!("Ask “{excerpt}…”"));
    assert!(!messages[1].user);
    assert_eq!(&*messages[1].text, "Done report chart");
}

#[test]
fn partial_pages_and_incomplete_or_unrelated_bodies_do_not_become_previews() {
    let mut latest = page(vec![], 8, None);
    let mut answer = item("assistant", "A🦐");
    let resource = |owner: &str, size: usize| {
        serde_json::from_value(json!({
            "itemId":owner, "entryKey":"message::answer",
            "fields":[{"name":"text","encoding":"text","revision":1,"sizeBytes":size}]
        }))
        .unwrap()
    };
    answer.text_resource = Some(resource("message", 6));
    latest.items.push(answer);
    assert_eq!(&*Snapshot::capture(&latest).messages[0].text, "A🦐");
    latest.has_newer = true;
    assert!(Snapshot::capture(&latest).messages.is_empty());
    latest.has_newer = false;
    for invalid in [resource("another", 6), resource("message", 8)] {
        latest.items[0].text_resource = Some(invalid);
        assert!(Snapshot::capture(&latest).messages.is_empty());
    }
}

#[test]
fn limits_keep_the_newest_messages_in_order_and_truncate_at_unicode_boundaries() {
    use super::snapshot::{MAX_BYTES, MAX_MESSAGE_BYTES, MAX_MESSAGES};
    let items = (0..MAX_MESSAGES + 2)
        .map(|i| item("user", &i.to_string()))
        .collect();
    let saved = snapshot(1, items);
    assert_eq!(saved.messages.len(), MAX_MESSAGES);
    assert_eq!(&*saved.messages[0].text, "2");
    assert_eq!(
        &*saved.messages.last().unwrap().text,
        (MAX_MESSAGES + 1).to_string()
    );

    let long = item("user", &"🦐".repeat(MAX_MESSAGE_BYTES / 4 + 1));
    let saved = snapshot(2, vec![long; MAX_MESSAGES]);
    assert_eq!(saved.messages.len(), MAX_BYTES / MAX_MESSAGE_BYTES);
    for message in &saved.messages {
        assert!(message.text.len() <= MAX_MESSAGE_BYTES);
        assert!(message.text.ends_with("🦐…"));
    }
}

pub(super) fn reading_items() -> Vec<Item> {
    (1..6)
        .map(|sequence| Item {
            id: format!("note-{sequence}"),
            sequence,
            ..item("user", "An ordinary message")
        })
        .collect()
}

#[test]
fn reopening_a_cached_conversation_keeps_the_readers_place_after_an_interrupted_refresh() {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    reopen(&mut store, &client, "chat").record(snapshot(8, reading_items()));

    let top = gpui::ListOffset {
        item_ix: 1,
        offset_in_item: px(17.),
    };
    let reading = reopen(&mut store, &client, "chat");
    let list = &reading.display().unwrap().list;
    assert!(list.is_following_tail());
    list.scroll_to(top);
    drop(reading);

    let back = reopen(&mut store, &client, "chat");
    let restored = &back.display().unwrap().list;
    assert_eq!(restored.logical_scroll_top(), top);
    assert!(!restored.is_following_tail());
}

#[test]
fn bot_previews_are_scoped_to_the_current_conversation_and_its_connection() {
    let mut store = Connections::default();
    let client = client();
    let other = Client::new("http://localhost", None).unwrap();
    store.register(client.connection_id());
    store.register(other.connection_id());
    let bot = |store: &mut Connections, client: &Client| {
        let mut cache = store.session(client, "chat").unwrap();
        cache.restore(store, Kind::Bot);
        cache
    };
    let mut ordinary = reopen(&mut store, &client, "chat");
    save(&mut ordinary, 2, "ordinary");
    let mut active = bot(&mut store, &client);
    assert!(first(&active).is_none());
    assert!(ordinary.retired());
    save(&mut active, 3, "delivered");
    save(&mut ordinary, 5, "old route");
    assert!(first(&bot(&mut store, &other)).is_none());
    let preview = bot(&mut store, &client);
    assert_eq!(first(&preview), Some("delivered"));
    let mut archive = store.session(&client, "chat").unwrap();
    archive.restore(&mut store, Kind::Archive);
    assert!(first(&archive).is_none());
    assert!(first(&preview).is_none());
    assert!(active.retired());
    assert!(first(&bot(&mut store, &client)).is_none());
    archive.forget(Revocation::Chat, &mut store);
    let mut live = bot(&mut store, &client);
    save(&mut live, 6, "new");
    let preview = bot(&mut store, &client);
    assert_eq!(first(&preview), Some("new"));
    store.clear_previews();
    assert!(first(&preview).is_none());
    save(&mut live, 7, "late");
    assert!(first(&bot(&mut store, &client)).is_none());
}

#[test]
fn evicting_a_loading_pane_cannot_hide_a_delayed_access_denial() {
    let local = client();
    let mut store = Connections::default();
    store.register(local.connection_id());
    let denied = reopen(&mut store, &local, "pending");
    let expired = reopen(&mut store, &local, "expired");
    for index in 0..MAX_SESSIONS {
        reopen(&mut store, &local, &format!("other-{index}"));
    }
    assert!(denied.retired() && expired.retired());
    save(&mut reopen(&mut store, &local, "pending"), 2, "restricted");
    denied.forget(Revocation::Chat, &mut store);
    assert!(first(&reopen(&mut store, &local, "pending")).is_none());
    expired.forget(Revocation::Connection, &mut store);
    assert!(store.session(&local, "other").is_none());
}

#[test]
fn unavailable_bot_keeps_the_preview_and_next_snapshot_but_archival_revokes_both() {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let open = |store: &mut Connections| {
        let mut cache = store.session(&client, "bot").unwrap();
        cache.restore(store, Kind::Bot);
        cache
    };
    let mut active = Some(open(&mut store));
    save(active.as_mut().unwrap(), 1, "before");
    for state in [BotState::Loading, BotState::Active] {
        assert!(!SessionCache::revoke_archived(
            &mut active,
            state,
            &mut store
        ));
        assert_eq!(first(&open(&mut store)), Some("before"));
    }
    save(active.as_mut().unwrap(), 2, "after");
    let viewer = open(&mut store);
    assert_eq!(first(&viewer), Some("after"));
    assert!(SessionCache::revoke_archived(
        &mut active,
        BotState::Archived,
        &mut store
    ));
    assert!(active.is_none() && viewer.retired());
    assert_eq!(first(&open(&mut store)), None);
}
