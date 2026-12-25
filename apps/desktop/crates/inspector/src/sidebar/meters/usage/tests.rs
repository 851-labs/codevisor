use super::{Credits, Period};
use chrono::{DateTime, TimeDelta, Utc};
use serde_json::json;

fn now() -> DateTime<Utc> {
    DateTime::from_timestamp(1_800_000_000, 0).unwrap()
}

fn period(used: f64, seconds: i64) -> Period {
    serde_json::from_value(json!({
        "label":"5-hour limit", "usedPercent":used, "durationMinutes":300,
        "resetsAt":(now()+TimeDelta::seconds(seconds)).to_rfc3339()
    }))
    .unwrap()
}

fn caption(w: &Period) -> String {
    w.reading(now()).caption.unwrap().replace('\u{a0}', " ")
}

#[test]
fn lower_and_higher_usage_than_the_even_share() {
    assert_eq!(
        caption(&period(10., 10800)),
        "30% in reserve · Lasts until reset · Resets in 3 hours"
    );
    assert_eq!(
        caption(&period(80., 10800)),
        "40% in deficit · Runs out in 30 minutes · Resets in 3 hours"
    );
    assert_eq!(
        caption(&period(40., 10800)),
        "On pace · Lasts until reset · Resets in 3 hours"
    );
}

#[test]
fn only_project_with_a_valid_reset_and_enough_elapsed_time() {
    assert_eq!(caption(&period(10., -20)), "Resets soon");
    assert_eq!(caption(&period(10., 21600)), "Resets in 6 hours");
    assert_eq!(caption(&period(10., 17461)), "Resets in 5 hours");
    assert!(caption(&period(10., 17460)).starts_with("7% in deficit"));
    let mut bad = period(10., 7200);
    bad.resets_at = Some("not a date".into());
    assert!(bad.reading(now()).caption.is_none());
    bad.resets_at = None;
    assert!(bad.reading(now()).caption.is_none());
}

#[test]
fn exhausted_and_unused_windows_do_not_produce_invalid_forecasts() {
    assert_eq!(
        caption(&period(-1., 3600)),
        "80% in reserve · Lasts until reset · Resets in 1 hour"
    );
    assert_eq!(
        caption(&period(101., 3600)),
        "20% in deficit · Runs out now · Resets in 1 hour"
    );
}

#[test]
fn format_numeric_credits_and_preserve_harness_labels() {
    let mut credit = Credits {
        has_credits: true,
        unlimited: false,
        balance: None,
    };
    assert_eq!(credit.display(), "Available");
    for (balance, text) in [
        ("12.3456", "12.35"),
        ("10000.500", "10,000.5"),
        ("0.0000", "0"),
        ("Paid plan", "Paid plan"),
    ] {
        credit.balance = Some(balance.into());
        assert_eq!(credit.display(), text);
    }
    credit.unlimited = true;
    assert_eq!(credit.display(), "Unlimited");
}

#[test]
fn server_timing_advances_without_new_usage_reads() {
    let mut w = period(40., 10800);
    let initial = w.reading(now()).pace.unwrap();
    assert_eq!((initial.expected, initial.reserve), (40., 0.));
    let later = w.reading(now() + TimeDelta::minutes(30)).pace.unwrap();
    assert_eq!((later.expected, later.reserve), (50., 10.));
    for minutes in [None, Some(0.), Some(-60.), Some(f64::MAX)] {
        w.duration_minutes = minutes;
        let reading = w.reading(now());
        assert!(reading.pace.is_none());
        assert_eq!(caption(&w), "Resets in 3 hours");
    }
}

#[test]
fn distant_reset_uses_local_weekday_and_clock_instead_of_a_long_countdown() {
    let w = period(10., 172800);
    let when = (now() + TimeDelta::days(2)).with_timezone(&chrono::Local);
    assert_eq!(caption(&w), format!("Resets {}", when.format("%a %H:%M")));
}

#[test]
fn a_midnight_reset_does_not_drift_as_the_view_rerenders() {
    let midnight = DateTime::parse_from_rfc3339("2026-12-28T00:00:00Z")
        .unwrap()
        .to_utc();
    let mut w = period(1., 0);
    w.duration_minutes = None;
    w.resets_at = Some(midnight.to_rfc3339());
    let reset = midnight.with_timezone(&chrono::Local).format("%a %H:%M");
    for micros in [0, 1, 501, 999, 85674] {
        let t = midnight - TimeDelta::days(2) + TimeDelta::microseconds(micros);
        let actual = w.reading(t).caption.unwrap().replace('\u{a0}', " ");
        assert_eq!(actual, format!("Resets {reset}"));
    }
}
