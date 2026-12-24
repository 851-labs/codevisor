use super::{Automations, Subscriptions};
use chrono::{DateTime, Utc};
use serde_json::json;

fn subscriptions() -> Subscriptions {
    serde_json::from_value(json!({"subscriptions":[
        {
            "id":"schedule", "plugin":"codevisor.clock", "pluginName":"Clock", "sessionId":"SESSION",
            "event":"at", "eventTitle":"Once", "label":"Tomorrow", "explained":"Once at noon",
            "note":"Review the changes", "firesAt":"2026-01-02T12:00:00.500+02:00"
        },
        {
            "id":"trigger", "plugin":"source", "pluginName":"Tracker", "sessionId":"session",
            "event":"changed", "eventTitle":"Issue updated", "explained":"Assigned to me", "firesAt":"invalid"
        },
        {
            "id":"elsewhere", "plugin":"source", "pluginName":"Tracker", "sessionId":"other",
            "event":"changed", "explained":"Assigned to me"
        }
    ]})).unwrap()
}

#[test]
fn session_rows_distinguish_schedule_and_trigger_and_tolerate_bad_dates() {
    let mut state = Automations::default();
    state.replace("session", subscriptions());
    let [clock, trigger] = state.events.as_slice() else {
        panic!("expected only this session's rows")
    };
    let now: DateTime<Utc> = "2026-01-02T09:59:00Z".parse().unwrap();
    assert!(clock.schedule());
    assert_eq!(clock.title(), "Tomorrow");
    assert_eq!(clock.countdown(now).unwrap().text(), "In 2 mins");
    assert_eq!(clock.note.as_deref(), Some("Review the changes"));
    assert!(!trigger.schedule());
    assert_eq!(trigger.label(), "Tracker · Issue updated");
    assert_eq!(trigger.explained, "Assigned to me");
    assert!(trigger.countdown(now).is_none());
}

#[test]
fn external_expiry_closes_only_the_affected_popover() {
    let mut state = Automations::default();
    state.replace("session", subscriptions());
    state.show("schedule", true);
    state.show("trigger", true);
    state.show("schedule", false);
    state.removed("schedule");
    assert_eq!(state.open.as_deref(), Some("trigger"));
    let mut refreshed = subscriptions();
    refreshed
        .subscriptions
        .retain(|event| event.id != "trigger");
    state.replace("session", refreshed);
    assert!(state.open.is_none());
    assert_eq!(state.events.len(), 1);
    assert_eq!(state.events[0].id, "schedule");
}
