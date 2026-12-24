use super::*;
use chrono::TimeZone;
use serde_json::json;

#[test]
fn a_snapshot_without_state_and_a_scheduled_event_refer_to_the_same_resume() {
    for time in [None, Some("2026-12-24T15:32:10Z")] {
        let pending: AutoResume = serde_json::from_value(json!({"resumesAt":time})).unwrap();
        let update = AutoResume::update(&json!({"state":"scheduled","resumesAt":time}))
            .unwrap()
            .unwrap();
        assert!(pending.matches_schedule(&update));
        assert!(!pending.matches_schedule(&AutoResume {
            state: Some("resuming".into()),
            resumes_at: time.map(Into::into)
        }));
    }
}

#[test]
fn inactive_unknown_and_finished_states_never_offer_cancellation() {
    let now = Local.with_ymd_and_hms(2026, 12, 24, 12, 0, 0).unwrap();
    assert_eq!(Notice::new(None, now), Notice::Inactive);
    for (state, expected) in [
        ("resuming", Notice::Resuming),
        ("failed", Notice::Failed),
        ("unknown", Notice::Inactive),
        ("cleared", Notice::Inactive),
    ] {
        let resume: AutoResume = serde_json::from_value(json!({"state":state})).unwrap();
        assert!(!resume.scheduled());
        assert_eq!(Notice::new(Some(&resume), now), expected);
    }
    assert_eq!(AutoResume::update(&json!({"state":"cleared"})), Some(None));
    for bad in [
        json!({}),
        json!({"state":"unexpected"}),
        json!({"state":"scheduled","resumesAt":true}),
    ] {
        assert_eq!(AutoResume::update(&bad), None);
    }
}

#[test]
fn resume_times_use_calendar_days_in_the_client_time_zone_across_years() {
    let at = |y, m, d, h| Local.with_ymd_and_hms(y, m, d, h, 30, 0).unwrap();
    let now = at(2026, 12, 31, 11);
    for (time, expected) in [
        (now, "Resuming shortly."),
        (at(2026, 12, 31, 12), "Resumes automatically at 12:30 PM."),
        (
            at(2027, 1, 1, 1),
            "Resumes automatically tomorrow at 1:30 AM.",
        ),
        (
            at(2027, 1, 3, 17),
            "Resumes automatically on Jan 3 at 5:30 PM.",
        ),
    ] {
        let value = time.with_timezone(&chrono::Utc).to_rfc3339();
        let resume = AutoResume {
            state: None,
            resumes_at: Some(value),
        };
        assert_eq!(
            Notice::new(Some(&resume), now),
            Notice::Scheduled(expected.into())
        );
    }
    for value in [None, Some("invalid".into())] {
        let pending = AutoResume {
            state: None,
            resumes_at: value,
        };
        assert_eq!(
            Notice::new(Some(&pending), now),
            Notice::Scheduled("Resumes automatically when your limit resets.".into())
        );
    }
}
