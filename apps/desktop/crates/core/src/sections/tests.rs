use super::*;

fn read(entries: Value) -> Sections {
    serde_json::from_value(json!({"entries": entries})).unwrap()
}

const A: Uuid = Uuid::from_u128(1);
const B: Uuid = Uuid::from_u128(2);

fn entry(key: &str, value: Value, (wall, counter, device): (i64, u64, &str)) -> Value {
    json!({
        "key":key, "value":value, "deleted":value.is_null(),
        "timestamp":{"wallMs":wall, "counter":counter, "deviceId":device}
    })
}

fn named(name: &str) -> Value {
    json!({"name":name, "position":"0000000000001"})
}

#[test]
fn merge_uses_wall_time_then_counter_then_device_for_each_key_in_either_order() {
    let a = format!("section:{A}");
    let b = format!("section:{B}");
    let first = read(json!([
        entry(&a, named("Latest wall"), (9, 0, "a")),
        entry(&b, named("Older counter"), (7, 1, "z")),
        entry("member:WS", json!({"section":B}), (8, 3, "z"))
    ]));
    let second = read(json!([
        entry(&a, named("Earlier wall"), (8, 99, "z")),
        entry(&b, named("Latest counter"), (7, 2, "a")),
        entry("member:ws", json!({"section":A}), (8, 3, "a"))
    ]));

    for sources in [[&first, &second], [&second, &first]] {
        let merged = Sections::merged(sources);
        assert_eq!(
            merged
                .items
                .iter()
                .map(|s| (s.id, s.name.as_str()))
                .collect::<Vec<_>>(),
            [(A, "Latest wall"), (B, "Latest counter")]
        );
        assert_eq!(merged.membership("Ws"), Some(B));
    }
}

#[test]
fn stale_replays_cannot_revive_deleted_or_unreadable_winners() {
    let a = format!("section:{A}");
    let b = format!("section:{B}");
    let old = (10, 0, "a");
    let new = (10, 0, "z");
    let stale = read(json!([
        entry(&a, named("Deleted"), old),
        entry(&b, named("Unreadable"), old),
        entry("member:removed", json!({"section": A}), old),
        entry("member:invalid", json!({"section": B}), old)
    ]));
    let mut deleted = entry(&a, named("Deleted"), new);
    deleted["deleted"] = json!(true);
    let latest = read(json!([
        deleted,
        entry(&b, json!({"name":"Unknown", "position":"bad"}), new),
        entry("member:REMOVED", Value::Null, new),
        entry("member:invalid", json!({"section":"bad"}), new),
        entry(&a, named("Stale duplicate"), old)
    ]));
    let concurrent = read(json!([entry(
        "member:moved",
        json!({"section": A}),
        (11, 0, "a")
    )]));
    let hidden = Sections::merged([&stale, &latest, &concurrent]);
    let replay = Sections::merged([&hidden, &stale]);
    assert!(replay.items.is_empty());
    assert_eq!(replay.membership("moved"), None);
    assert!(replay.move_member("other", Some(A)).is_empty());

    let restored = read(json!([
        entry(&a, named("Restored A"), (12, 0, "a")),
        entry(&b, named("Restored B"), (12, 0, "a"))
    ]));
    let merged = Sections::merged([&restored, &replay, &stale]);
    assert_eq!(merged.items.len(), 2);
    assert_eq!(merged.membership("removed"), None);
    assert_eq!(merged.membership("invalid"), None);
    assert_eq!(merged.membership("moved"), Some(A));
}

#[test]
fn equal_timestamps_do_not_replace_an_existing_tombstone() {
    let key = format!("section:{A}");
    let stamp = (5, 2, "same");
    let deleted = read(json!([entry(&key, Value::Null, stamp)]));
    let replay = read(json!([entry(&key, named("Duplicate"), stamp)]));
    assert!(Sections::merged([&deleted, &replay]).get(A).is_none());
    assert_eq!(
        Sections::merged([&replay, &deleted]).get(A).unwrap().name,
        "Duplicate"
    );
}

#[test]
fn a_newer_unresolved_move_hides_the_old_group_until_the_destination_arrives() {
    let local = read(json!([
        entry(&format!("section:{A}"), named("Local"), (1, 0, "a")),
        entry("member:ws", json!({"section":A}), (2, 0, "a"))
    ]));
    let moved = read(json!([entry(
        "member:ws",
        json!({"section":B}),
        (3, 0, "b")
    )]));
    let pending = Sections::merged([&moved, &local]);
    assert_eq!(pending.membership("ws"), None);
    assert_eq!(pending.delete(A).entries.len(), 1);

    let destination = read(json!([entry(
        &format!("section:{B}"),
        named("Remote"),
        (1, 0, "b")
    )]));
    let snapshot = Sections::merged([&pending]);
    let merged = Sections::merged([&snapshot, &destination]);
    assert_eq!(merged.membership("ws"), Some(B));
    assert!(merged.move_member("ws", Some(B)).is_empty());
    assert_eq!(merged.delete(B).entries[0]["key"], "member:ws");
}

#[test]
fn a_move_to_a_remote_section_only_writes_the_member_and_beats_the_merged_clock() {
    let mut owner = Sections::merged([]);
    let remote = read(json!([
        entry(&format!("section:{B}"), named("Remote"), (10, 0, "peer")),
        entry("member:ws", Value::Null, (5000, 8, "peer"))
    ]));
    assert!(owner.move_member("ws", Some(B)).is_empty());
    let merged = Sections::merged([&owner, &remote]);
    let mut changes = merged.move_member("WS", Some(B));
    owner.stamp(&mut changes, 100, A);
    assert_eq!(
        json!(changes),
        json!({"entries":[{
            "key":"member:ws", "value":{"section":B}, "deleted":false,
            "timestamp":{"wallMs":5000,"counter":9,"deviceId":A}
        }]})
    );
    assert!(owner.get(B).is_none());
    assert_eq!(remote.membership("ws"), None);
    let saved = read(json!(changes.entries));
    assert_eq!(
        Sections::merged([&saved, &remote]).membership("ws"),
        Some(B)
    );
}

#[test]
fn observing_a_snapshot_only_advances_the_clock_and_preserves_unsaved_stamps() {
    let mut owner = Sections::default();
    let mut changes = owner.create(A, "One", None).unwrap();
    let remote = read(json!([
        entry(&format!("section:{B}"), named("Remote"), (10, 0, "peer")),
        entry("future:key", json!(false), (90, 4, "peer"))
    ]));
    let merged = Sections::merged([&owner, &remote]);
    owner.observe(&merged);
    assert!(owner.items.is_empty());
    owner.stamp(&mut changes, 90, A);
    assert_eq!(
        changes.entries[0]["timestamp"],
        json!({"wallMs":90,"counter":5,"deviceId":A})
    );

    owner.observe(&merged);
    let ahead = Sections::merged([&remote, &owner]);
    let mut next = ahead.create(Uuid::from_u128(3), "Two", Some("ws")).unwrap();
    let mut other = Sections::default();
    other.stamp(&mut next, 1, B);
    assert_eq!(next.entries[0]["timestamp"]["counter"], 6);
    assert_eq!(next.entries[1]["timestamp"]["counter"], 7);
    other.stamp(&mut changes, 91, B);
    assert_eq!(
        changes.entries[0]["timestamp"],
        json!({"wallMs":91,"counter":0,"deviceId":B})
    );
}

#[test]
fn stamping_an_empty_move_leaves_the_owner_clock_untouched() {
    let peer = read(json!([entry("member:ws", Value::Null, (50, 0, "peer"))]));
    let mut owner = Sections::default();
    let mut empty = peer.move_member("ws", None);
    owner.stamp(&mut empty, 10, A);

    let mut changes = owner.create(B, "Local", None).unwrap();
    owner.stamp(&mut changes, 10, A);
    assert_eq!(
        changes.entries[0]["timestamp"],
        json!({"wallMs":10, "counter":0, "deviceId":A})
    );
}

#[test]
fn a_full_server_counter_rolls_into_the_next_millisecond() {
    let mut owner = read(json!([{
        "key":"member:ws", "deleted":true,
        "timestamp":{"wallMs":50, "counter":9_007_199_254_740_991_u64}
    }]));
    let mut changes = owner.create(A, "Work", Some("ws")).unwrap();
    owner.stamp(&mut changes, 10, B);
    assert_eq!(
        changes.entries[0]["timestamp"],
        json!({"wallMs":51, "counter":0, "deviceId":B})
    );
    assert_eq!(
        changes.entries[1]["timestamp"],
        json!({"wallMs":51, "counter":1, "deviceId":B})
    );
}

#[test]
fn an_exhausted_clock_cannot_seed_a_snapshot_that_would_repeat_a_stamp() {
    let exhausted = entry("member:ws", Value::Null, (i64::MAX, u64::MAX, "peer"));
    assert!(serde_json::from_value::<Sections>(json!({"entries":[exhausted]})).is_err());
}

#[test]
fn moving_across_tight_position_boundaries_preserves_the_neighbours() {
    let lower = "0123456789ab8";
    let upper = "0123456789ab8001";
    let middle = position::between(Some(lower), Some(upper), &A.to_string()).unwrap();
    assert!(lower < middle.as_str() && middle.as_str() < upper);
    assert!(position::valid(&middle));
    assert!(position::between(Some(upper), Some(lower), "id").is_none());
    assert!(position::between(Some(lower), Some(lower), "id").is_none());
    assert!(position::between(None, Some("invalid"), "id").is_none());
}

#[test]
fn one_merge_creates_a_named_section_and_moves_its_bot_even_if_a_peer_clock_is_ahead() {
    let mut store = read(json!([{
        "key": format!("section:{B}"), "value":null, "deleted":true,
        "timestamp":{"wallMs":5000,"counter":4,"deviceId":"peer"}
    }]));
    let mut changes = store.create(A, "  Design  ", Some("ABC")).unwrap();
    store.stamp(&mut changes, 100, B);
    let entries = &changes.entries;
    assert_eq!(entries[0]["value"]["name"], "Design");
    assert_eq!(
        entries[0]["timestamp"],
        json!({"wallMs":5000,"counter":5,"deviceId":B})
    );
    assert_eq!(entries[1]["timestamp"]["counter"], 6);
    assert_eq!(entries[1]["key"], "member:abc");
    assert_eq!(entries[1]["value"]["section"], A.to_string());
}

#[test]
fn orphaned_memberships_and_invalid_sections_do_not_hide_conversations() {
    let time = json!({"wallMs":1,"counter":0,"deviceId":"peer"});
    let store = read(json!([
        {"key":format!("section:{A}"),"value":{"position":"0000000000001","name":"Main"},"timestamp":time},
        {"key":format!("section:{B}"),"value":{"position":"bad","name":"Bad"},"timestamp":time},
        {"key":"member:first","value":{"section":A},"timestamp":time},
        {"key":"member:second","value":{"section":B},"timestamp":time}
    ]));
    assert_eq!(store.items.len(), 1);
    assert_eq!(store.membership("FIRST"), Some(A));
    assert_eq!(store.membership("second"), None);
    let deleted = store.delete(A);
    assert_eq!(deleted.entries.len(), 2);
    assert!(
        deleted
            .entries
            .iter()
            .all(|entry| entry["deleted"] == true && entry["value"].is_null())
    );
    assert_eq!(deleted.entries[0]["key"], "member:first");
    assert_eq!(deleted.entries[1]["key"], format!("section:{A}"));
}

#[test]
fn moving_a_section_changes_only_its_position() {
    let time = json!({"wallMs":1,"counter":0,"deviceId":"peer"});
    let store = read(json!([
        {"key":format!("section:{B}"),"value":{"position":"0100000000008","name":"Later"},"timestamp":time},
        {"key":format!("section:{A}"),"value":{"position":"0100000000001","name":"First"},"timestamp":time}
    ]));
    let changes = store.reorder(A, 1).unwrap();
    assert_eq!(changes.entries.len(), 1);
    let section = &changes.entries[0];
    assert_eq!(section["value"]["name"], "First");
    assert!(section["value"]["position"].as_str().unwrap() > "0100000000008");
    assert!(store.reorder(B, 1).unwrap().is_empty());
    assert!(store.rename(A, "  First  ").unwrap().is_empty());
    assert!(store.delete(Uuid::from_u128(3)).is_empty());
}
