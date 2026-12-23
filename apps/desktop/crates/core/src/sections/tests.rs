use super::*;

fn read(entries: Value) -> Sections {
    serde_json::from_value(json!({"entries": entries})).unwrap()
}

const A: Uuid = Uuid::from_u128(1);
const B: Uuid = Uuid::from_u128(2);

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
