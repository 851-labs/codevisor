use super::*;

fn entry(key: &str, value: Value, wall: u64) -> Value {
    json!({"key":key,"value":value,"timestamp":{"wallMs":wall,"counter":2,"deviceId":"owner"}})
}

fn document(entries: Vec<Value>) -> Synced {
    serde_json::from_value(json!({"entries":entries})).unwrap()
}

fn retention(days: Retention) -> Choices {
    Choices {
        archived_chat_retention: Some(days),
        ..Choices::default()
    }
}

#[test]
fn refreshing_or_discarding_preserves_the_independent_fields_on_the_current_machine() {
    let current = Choices {
        share_analytics: Some(false),
        share_crash_reports: Some(true),
        archived_chat_retention: Some(Retention::Never),
    };
    let mut state = OfflineChoices {
        pending: Choices {
            share_crash_reports: Some(false),
            ..Choices::default()
        },
        last_seen: Some(retention(Retention::Month)),
    };
    assert_eq!(
        state.visible(None).archived_chat_retention,
        Some(Retention::Month)
    );
    let merged = state.visible(Some(current));
    assert_eq!(
        merged,
        Choices {
            share_crash_reports: Some(false),
            ..current
        }
    );
    let pending = state.pending;
    state.pending = pending.with(retention(Retention::Week));
    state.discard(pending);
    assert_eq!(state.pending.archived_chat_retention, Some(Retention::Week));
    state.discard(state.pending);
    assert!(state.pending.empty());
    assert_eq!(state.visible(Some(current)), current);
}

#[test]
fn selecting_a_shorter_lifetime_reviews_against_the_actual_destination() {
    let week = retention(Retention::Week);
    let never = retention(Retention::Never);
    assert!(week.shortens(Choices::default()));
    assert!(retention(Retention::Quarter).shortens(never));
    assert!(!Choices::default().shortens(never));
    assert!(!never.shortens(week));
    assert!(!retention(Retention::Month).shortens(Choices::default()));
    assert_eq!(
        week.review(Choices::default()),
        "Delete archived chats  ·  After 30 days → After 7 days"
    );
    assert!(week.review(week).contains("unchanged"));
}

#[test]
fn an_unrelated_edit_advances_the_clock_without_publishing_any_other_key() {
    let shown = document(vec![entry(ANALYTICS, json!(true), 5)]);
    let live = document(vec![
        entry(ANALYTICS, json!(true), 5),
        entry(REPORTS, json!(false), 20),
    ]);
    let patch = Choices {
        share_analytics: Some(false),
        ..Choices::default()
    };
    assert_eq!(
        patch.updates(&shown, &live, 15, "rust").unwrap(),
        vec![json!({
            "key": ANALYTICS, "value": false, "timestamp": {"wallMs":20,"counter":3,"deviceId":"rust"}
        })]
    );
    assert_eq!(
        patch.review(Choices::read(&live).unwrap()),
        "Share usage analytics  ·  On → Off"
    );
}

#[test]
fn an_old_confirmation_cannot_shorten_a_new_policy_or_overwrite_a_tombstone() {
    let seen = entry(RETENTION, json!("7-days"), 3);
    let shown = document(vec![seen.clone()]);
    let patch = retention(Retention::Month).with(Choices {
        share_analytics: Some(true),
        ..Choices::default()
    });
    assert!(!patch.shortens(Choices::read(&shown).unwrap()));
    let mut deleted = entry(RETENTION, Value::Null, 10);
    deleted["deleted"] = json!(true);
    let mut tie = seen;
    tie["timestamp"]["deviceId"] = json!("new-owner");
    for item in [entry(RETENTION, json!("never"), 14), deleted, tie] {
        let after = document(vec![item]);
        assert!(patch.updates(&shown, &after, 20, "rust").is_err());
    }
}

#[test]
fn retry_after_a_lost_receipt_never_rewrites_confirmed_values() {
    let patch = retention(Retention::Never).with(Choices {
        share_analytics: Some(false),
        ..Choices::default()
    });
    let shown = document(vec![]);
    let half = document(vec![entry(ANALYTICS, json!(false), 11)]);
    let writes = patch.updates(&shown, &half, 12, "profile").unwrap();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0]["key"], RETENTION);
    let done = document(vec![
        entry(ANALYTICS, json!(false), 11),
        writes.into_iter().next().unwrap(),
    ]);
    assert!(
        patch
            .updates(&shown, &done, 12, "profile")
            .unwrap()
            .is_empty()
    );
    assert_ne!(
        Choices::read(&half).unwrap().with(patch),
        Choices::read(&half).unwrap()
    );
    assert_eq!(Choices::read(&done).unwrap(), patch);
}

#[test]
fn unknown_values_and_duplicate_keys_cannot_be_mistaken_for_defaults() {
    for entries in [
        vec![entry(ANALYTICS, json!("false"), 1)],
        vec![entry(RETENTION, json!("longer"), 1)],
        vec![
            entry(REPORTS, json!(true), 1),
            entry(REPORTS, json!(false), 2),
        ],
    ] {
        assert!(Choices::read(&document(entries)).is_err());
    }
    let unrelated = document(vec![entry("feature", json!({"opaque":true}), 3)]);
    assert!(Choices::read(&unrelated).unwrap().empty());
}
