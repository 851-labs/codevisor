use super::*;
use serde_json::json;

fn workspace(id: &str, when: &str) -> Workspace {
    serde_json::from_value(json!({
        "id":id,"name":"Notes","handle":"notes","projectId":"p",
        "serverId":"host","isArchived":true,"createdAt":"2025-01-01","archivedAt":when
    }))
    .unwrap()
}

#[test]
fn archived_entries_share_order_and_page_limits_including_time_zones() {
    let early = workspace("early", "2025-05-10");
    let late = workspace("late", "2025-05-11T00:00:00Z");
    let kept = [
        ("cloud", "2025-05-11T00:30:00+01:00", &1),
        ("first", "2025-05-12", &2),
        ("undated", "unknown", &3),
    ];
    let page = |selected| {
        combined(
            &[&late, &early],
            kept.into_iter(),
            std::iter::empty(),
            &HashSet::new(),
            selected,
            3,
        )
        .unwrap()
    };
    let (records, more) = page(None);
    assert!(more);
    assert!(
        matches!(records.as_slice(), [Row::Cloud(2),Row::Machine(ws),Row::Cloud(1)] if ws.id=="late")
    );
    let (records, more) = page(Some(("host", "early")));
    assert!(more);
    assert!(matches!(records.last(),Some(Row::Machine(ws)) if ws.id == "early"));
    let (records, _) = page(Some(("elsewhere", "early")));
    assert_eq!(records.len(), 3);
}

#[test]
fn only_cloud_entries_and_arrival_of_a_live_copy() {
    let kept = [("notes", "2026-01-01", &1), ("garden", "2026-02-01", &2)];
    let mut held = HashSet::new();
    let (records, more) =
        combined(&[], kept.into_iter(), std::iter::empty(), &held, None, 10).unwrap();
    assert!(!more);
    assert!(matches!(records.as_slice(), [Row::Cloud(2), Row::Cloud(1)]));
    held.insert("notes".into());
    let (records, _) =
        combined(&[], kept.into_iter(), std::iter::empty(), &held, None, 10).unwrap();
    assert!(matches!(records.as_slice(), [Row::Cloud(2)]));
    held.insert("garden".into());
    assert!(combined(&[], kept.into_iter(), std::iter::empty(), &held, None, 10).is_none());
}
