use super::*;
use crate::{
    api::Page,
    cache::{
        Connections,
        tests::{client, reading_items, reopen},
    },
    rows::{Disclosure, timeline},
    tests::page,
};
use desktop_core::Client;

fn messages(range: std::ops::Range<u64>) -> Page {
    let mut result = page(
        Vec::new(),
        60,
        (range.start > 1)
            .then(|| range.start.to_string())
            .as_deref(),
    );
    result.items = range
        .map(|sequence| Item {
            id: format!("note-{sequence}"),
            sequence,
            role: "user".into(),
            text: "A real paragraph".into(),
            ..Default::default()
        })
        .collect();
    result
}

fn loaded(cache: &mut SessionCache, page: Page) -> (History, Vec<Line>, ListState) {
    cache.record(Snapshot::capture(&page));
    let mut history = History::default();
    history.snapshot(page);
    let rows = timeline(&history, &Disclosure::default());
    let list = ListState::new(rows.len(), ListAlignment::Top, px(320.));
    list.set_follow_mode(FollowMode::Tail);
    (history, rows, list)
}

fn read_up() -> (Connections, Client, SessionCache) {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let mut first = reopen(&mut store, &client, "chat");
    let (_, rows, list) = loaded(&mut first, messages(1..6));
    list.scroll_to(ListOffset {
        item_ix: 1,
        offset_in_item: px(19.),
    });
    first.remember(&list, &rows);
    let reopened = reopen(&mut store, &client, "chat");
    (store, client, reopened)
}

#[test]
fn the_same_message_is_visible_when_a_newer_page_has_pushed_it_out_of_view() {
    let (_store, _, mut back) = read_up();
    let (mut history, rows, list) = loaded(&mut back, messages(7..11));
    let fetch = back.restore_position(&list, &rows, &history).unwrap();
    assert_eq!(fetch, Request::Older("7".into()));
    assert!(back.restore_position(&list, &rows, &history).is_none());
    history.prepend(messages(4..7));
    assert!(back.restore_position(&list, &rows, &history).is_none());
    back.loaded(&fetch, history.before.as_deref(), false);
    let fetch = back.restore_position(&list, &rows, &history).unwrap();
    assert_eq!(fetch, Request::Older("4".into()));
    history.prepend(messages(2..4));
    let rows = timeline(&history, &Disclosure::default());
    list.splice(0..list.item_count(), rows.len());
    assert!(back.restore_position(&list, &rows, &history).is_none());
    let top = list.logical_scroll_top();
    assert_eq!(top.offset_in_item, px(19.));
    assert_eq!(rows[top.item_ix].message().unwrap().turn.item.id, "note-2");
    assert!(!list.is_following_tail());
}

#[test]
fn a_changed_message_at_the_same_position_cannot_capture_the_reader() {
    for replacement in [false, true] {
        let (_store, _, mut back) = read_up();
        let mut page = messages(1..6);
        if replacement {
            page.items[1].id = "replacement".into();
        } else {
            page.items.remove(1);
        }
        let (history, rows, list) = loaded(&mut back, page);
        assert!(back.restore_position(&list, &rows, &history).is_none());
        assert!(list.is_following_tail());
    }
}

#[test]
fn incomplete_history_never_creates_an_unbounded_request_loop() {
    let (_store, _, mut back) = read_up();
    let (mut history, rows, list) = loaded(&mut back, messages(100..103));
    for next in (92..100).rev() {
        let fetch = back.restore_position(&list, &rows, &history).unwrap();
        history.prepend(messages(next..next + 1));
        back.loaded(&fetch, history.before.as_deref(), false);
    }
    assert!(back.restore_position(&list, &rows, &history).is_none());
    assert!(list.is_following_tail());
}

#[test]
fn scrolling_and_rejected_history_reads_cancel_late_repositioning() {
    for failed in [true, false] {
        let (_store, _, mut back) = read_up();
        let (mut history, rows, list) = loaded(&mut back, messages(7..12));
        let fetch = back.restore_position(&list, &rows, &history).unwrap();
        if !failed {
            list.scroll_to(ListOffset {
                item_ix: 3,
                offset_in_item: px(42.),
            });
        }
        history.prepend(messages(1..7));
        back.loaded(&fetch, history.before.as_deref(), failed);
        let rows = timeline(&history, &Disclosure::default());
        let top = list.logical_scroll_top();
        assert!(back.restore_position(&list, &rows, &history).is_none());
        assert_eq!(list.logical_scroll_top(), top);
    }
}

#[test]
fn returning_to_the_bottom_and_closing_beats_a_late_close_from_an_old_pane() {
    let (mut store, client, mut old) = read_up();
    let (_, old_rows, old_list) = loaded(&mut old, messages(1..8));
    let mut newer = reopen(&mut store, &client, "chat");
    let (history, rows, list) = loaded(&mut newer, messages(1..9));
    newer.restore_position(&list, &rows, &history);
    assert!(!list.is_following_tail());
    list.set_follow_mode(FollowMode::Tail);
    newer.remember(&list, &rows);
    drop(newer);
    old_list.scroll_to(ListOffset::default());
    old.restore_position(&old_list, &old_rows, &history);
    old.remember(&old_list, &old_rows);
    let mut back = reopen(&mut store, &client, "chat");
    assert!(back.display().unwrap().list.is_following_tail());
    let (history, rows, list) = loaded(&mut back, messages(1..12));
    assert!(back.restore_position(&list, &rows, &history).is_none());
    assert!(list.is_following_tail());
}

#[test]
fn a_cache_reset_revokes_position_and_older_page_requests() {
    let (mut store, client, mut old) = read_up();
    store.clear_previews();
    let (history, rows, list) = loaded(&mut old, messages(7..12));
    assert!(old.restore_position(&list, &rows, &history).is_none());
    let mut back = reopen(&mut store, &client, "chat");
    let mut original = messages(1..6);
    original.items = reading_items();
    let (history, rows, list) = loaded(&mut back, original);
    back.restore_position(&list, &rows, &history);
    assert!(list.is_following_tail());
}

#[test]
fn a_local_send_during_reopen_cancels_both_the_preview_and_delayed_history_restore() {
    let (mut store, client, mut back) = read_up();
    assert!(!back.display().unwrap().list.is_following_tail());
    back.follow_latest();
    assert!(back.display().unwrap().list.is_following_tail());
    let (history, rows, list) = loaded(&mut back, messages(7..12));
    assert!(back.restore_position(&list, &rows, &history).is_none());
    let mut another = reopen(&mut store, &client, "chat");
    let (history, rows, list) = loaded(&mut another, messages(1..12));
    assert!(another.restore_position(&list, &rows, &history).is_none());
    assert!(list.is_following_tail());
}

fn archive(store: &mut Connections, client: &Client, session: &str) -> SessionCache {
    let mut cache = store.session(client, session).unwrap();
    cache.restore(store, crate::cache::Kind::Archive);
    cache
}

fn mark(query: &str) -> Option<Bookmark> {
    Bookmark::capture(query, &Default::default())
}

#[test]
fn archive_reopens_find_once_after_the_saved_page_and_offset_have_returned() {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let mut first = archive(&mut store, &client, "a");
    let (_, rows, list) = loaded(&mut first, messages(1..4));
    list.scroll_to(ListOffset {
        item_ix: 1,
        offset_in_item: px(9.),
    });
    first.remember(&list, &rows);
    first.remember_find(|| mark("Note"));
    let mut back = archive(&mut store, &client, "a");
    let preview = back.display().unwrap();
    assert_eq!(preview.snapshot.messages.len(), 3);
    assert_eq!(&*preview.snapshot.messages[1].text, "A real paragraph");
    let (mut history, rows, list) = loaded(&mut back, messages(4..7));
    let request = back.restore_position(&list, &rows, &history).unwrap();
    assert!(back.take_find().is_none());
    history.prepend(messages(1..4));
    back.loaded(&request, history.before.as_deref(), false);
    let rows = timeline(&history, &Disclosure::default());
    list.splice(0..list.item_count(), rows.len());
    assert!(back.restore_position(&list, &rows, &history).is_none());
    assert_eq!(list.logical_scroll_top().offset_in_item, px(9.));
    assert_eq!(&*back.take_find().unwrap().query, "Note");
    assert!(back.take_find().is_none());
}

#[test]
fn archived_find_is_private_to_the_current_session_and_connection() {
    let mut store = Connections::default();
    let a = client();
    let b = client();
    store.register(a.connection_id());
    store.register(b.connection_id());
    archive(&mut store, &a, "a").remember_find(|| mark("Note"));
    assert!(archive(&mut store, &b, "a").take_find().is_none());
    assert!(archive(&mut store, &a, "b").take_find().is_none());
    let mut retired = archive(&mut store, &a, "a");
    store.retire(Some(a.connection_id()));
    assert!(retired.take_find().is_none());
    store.register(a.connection_id());
    assert!(archive(&mut store, &a, "a").take_find().is_none());
}

#[test]
fn closing_find_and_newer_readers_supersede_late_archive_releases() {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let old = archive(&mut store, &client, "a");
    old.remember_find(|| mark("Note"));
    let mut next = archive(&mut store, &client, "a");
    next.cancel_restore();
    assert!(next.take_find().is_none());
    next.remember_find(|| None);
    old.remember_find(|| mark("Old"));
    assert!(archive(&mut store, &client, "a").take_find().is_none());
}

#[test]
fn archive_search_and_live_previews_never_cross_classification_or_access_changes() {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let mut live = reopen(&mut store, &client, "a");
    loaded(&mut live, messages(1..4));
    let first = archive(&mut store, &client, "a");
    first.remember_find(|| mark("Note"));
    assert!(live.retired());
    let live = reopen(&mut store, &client, "a");
    assert!(live.display().is_none());
    assert!(first.retired());
    let mut cleared = archive(&mut store, &client, "a");
    assert!(cleared.take_find().is_none());
    cleared.remember_find(|| mark("Archived"));
    cleared.forget(crate::cache::Revocation::Chat, &mut store);
    assert!(archive(&mut store, &client, "a").take_find().is_none());
}

fn load_earlier(cache: &mut SessionCache, history: &mut History, fetch: &Request, start: u64) {
    history.prepend(messages(start..start + 32));
    cache.loaded(fetch, history.before.as_deref(), false);
}

#[test]
fn the_top_line_and_pixel_offset_restore_after_reading_a_thousand_message_archive() {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let mut first = archive(&mut store, &client, "wren");
    let (mut history, _, list) = loaded(&mut first, messages(993..1025));
    for page in (0..31).rev() {
        let fetch = Request::Older(history.before.clone().unwrap());
        load_earlier(&mut first, &mut history, &fetch, 1 + page * 32);
    }
    let rows = timeline(&history, &Disclosure::default());
    list.splice(0..list.item_count(), rows.len());
    let target = rows
        .iter()
        .position(|line| line.message().is_some_and(|m| m.turn.item.id == "note-20"))
        .unwrap();
    list.scroll_to(ListOffset {
        item_ix: target,
        offset_in_item: px(17.),
    });
    first.remember(&list, &rows);
    first.remember_find(|| mark("paragraph"));
    drop(first);

    let mut back = archive(&mut store, &client, "wren");
    let (mut history, _, list) = loaded(&mut back, messages(993..1025));
    for page in (0..31).rev() {
        let rows = timeline(&history, &Disclosure::default());
        let fetch = back
            .restore_position(&list, &rows, &history)
            .expect("revisit the previously loaded history");
        assert!(back.take_find().is_none());
        assert_eq!(fetch, Request::Older((33 + page * 32_u64).to_string()));
        load_earlier(&mut back, &mut history, &fetch, 1 + page * 32);
    }
    let rows = timeline(&history, &Disclosure::default());
    list.splice(0..list.item_count(), rows.len());
    assert!(back.restore_position(&list, &rows, &history).is_none());
    let top = list.logical_scroll_top();
    assert_eq!(rows[top.item_ix].message().unwrap().turn.item.id, "note-20");
    assert_eq!(top.offset_in_item, px(17.));
    assert!(back.take_find().is_some());
}

#[test]
fn a_changed_cursor_without_older_messages_does_not_trigger_another_fetch() {
    let (_store, _, mut back) = read_up();
    let (mut history, rows, list) = loaded(&mut back, messages(100..103));
    let fetch = back.restore_position(&list, &rows, &history).unwrap();
    history.before = Some("different cursor".into());
    back.loaded(&fetch, history.before.as_deref(), false);
    assert!(back.restore_position(&list, &rows, &history).is_none());
}

mod links;
