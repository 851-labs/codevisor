use super::*;

fn quoted_page() -> Page {
    let mut page = messages(1..12);
    page.items[10].text =
        r#"<codevisor-quote role="user" message="note-4">real</codevisor-quote>"#.into();
    page
}

fn quoted_preview() -> (Connections, SessionCache) {
    let mut store = Connections::default();
    let client = client();
    store.register(client.connection_id());
    let mut first = reopen(&mut store, &client, "chat");
    first.record(Snapshot::capture(&quoted_page()));
    let back = reopen(&mut store, &client, "chat");
    (store, back)
}

#[test]
fn cached_quote_jump_becomes_the_live_reading_position() {
    let (_store, mut cache) = quoted_preview();
    let snapshot = cache.display().unwrap().snapshot.clone();
    let jump = cache.jump(&snapshot, 10, 0).unwrap();
    assert_eq!(jump.target, 3);
    assert_eq!(jump.passage, Some(2..6));
    let preview = cache.display().unwrap();
    assert!(!preview.list.is_following_tail());
    assert_eq!(preview.list.logical_scroll_top().item_ix, 3);
    let (history, rows, list) = loaded(&mut cache, messages(1..12));
    assert!(cache.restore_position(&list, &rows, &history).is_none());
    assert_eq!(
        rows[list.logical_scroll_top().item_ix]
            .message()
            .unwrap()
            .turn
            .item
            .id,
        "note-4"
    );
    assert!(cache.jump(&snapshot, 10, 0).is_none());
}

#[test]
fn stale_clicks_cannot_revive_a_retired_or_replaced_preview() {
    let (mut store, mut cache) = quoted_preview();
    let snapshot = cache.display().unwrap().snapshot.clone();
    assert!(cache.jump(&Arc::new((*snapshot).clone()), 10, 0).is_none());
    assert!(cache.jump(&snapshot, 10, 1).is_none());
    assert!(cache.jump(&snapshot, 12, 0).is_none());
    assert!(cache.display().unwrap().list.is_following_tail());
    store.clear_previews();
    assert!(cache.jump(&snapshot, 10, 0).is_none());
}

#[test]
fn quote_choice_survives_a_short_preview_clamping_to_the_bottom_before_attachments_load() {
    let (_store, mut cache) = quoted_preview();
    let snapshot = cache.display().unwrap().snapshot.clone();
    cache.jump(&snapshot, 10, 0).unwrap();
    let display = cache.display.as_mut().unwrap();
    display.jump = None;
    display.list.set_follow_mode(FollowMode::Tail);
    let (history, rows, list) = loaded(&mut cache, messages(1..12));
    assert!(cache.restore_position(&list, &rows, &history).is_none());
    assert!(!list.is_following_tail());
    assert_eq!(
        rows[list.logical_scroll_top().item_ix]
            .message()
            .unwrap()
            .turn
            .item
            .id,
        "note-4"
    );
}

#[test]
fn a_live_highlight_needs_the_original_source_and_a_unique_matching_target() {
    let (_store, mut cache) = quoted_preview();
    let snapshot = cache.display().unwrap().snapshot.clone();
    cache.jump(&snapshot, 10, 0).unwrap();
    let (history, _, _) = loaded(&mut cache, quoted_page());
    assert!(cache.live_quote(&history).is_some());
    for edit in 0..6 {
        let mut page = quoted_page();
        match edit {
            0 => page.items[3].sequence = 71,
            1 => page.items[10].sequence = 81,
            2 => page.items[1].message_id = Some("note-4".to_owned()),
            3 => page.items[10].text = page.items[10].text.replace("note-4", "note-2"),
            4 => page.items[3].session_id = "other".into(),
            _ => page.items[10].role = "assistant".into(),
        }
        let mut changed = History::default();
        changed.snapshot(page);
        assert!(cache.live_quote(&changed).is_none());
    }
    cache.cancel_restore();
    assert!(cache.live_quote(&history).is_none());
}

#[test]
fn scrolling_after_a_jump_wins_even_before_the_highlight_clears() {
    let (_store, mut cache) = quoted_preview();
    let snapshot = cache.display().unwrap().snapshot.clone();
    cache.jump(&snapshot, 10, 0).unwrap();
    let display = cache.display().unwrap();
    display.movement.set(Some(Movement::Scroll));
    display.list.scroll_to(ListOffset {
        item_ix: 7,
        offset_in_item: px(4.),
    });
    let (history, rows, list) = loaded(&mut cache, quoted_page());
    assert!(cache.live_quote(&history).is_none());
    assert!(cache.restore_position(&list, &rows, &history).is_none());
    assert_eq!(
        rows[list.logical_scroll_top().item_ix]
            .message()
            .unwrap()
            .turn
            .item
            .id,
        "note-8"
    );
}
