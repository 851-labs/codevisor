use super::{Check, Checks};

#[test]
fn returning_to_the_first_server_does_not_repeat_a_dismissed_login_question() {
    let [mut a, mut b] = [Checks::default(), Checks::default()];
    let question = serde_json::from_str(r#"{"state":"done","claudeCodeLogin":{}}"#).unwrap();
    assert!(a.seen.observe(&question));
    assert!(b.seen.observe(&question));
    assert!(!a.seen.observe(&question));
    let quiet = serde_json::from_str(r#"{"state":"done"}"#).unwrap();
    assert!(!a.seen.observe(&quiet));
    assert!(a.seen.observe(&question));
    assert!(!b.seen.observe(&question));
}

#[test]
fn hiding_the_desk_or_covering_a_response_keeps_the_automatic_check_pending() {
    let mut checks = Checks::default();
    checks.request(Check::Automatic);
    assert_eq!(checks.next(false), Some(Check::Automatic));
    let first = checks.revision;
    assert!(!checks.finish(Check::Automatic, first, false));
    assert_eq!(checks.next(false), Some(Check::Automatic));
    assert!(checks.finish(Check::Automatic, first, true));
    assert_eq!(checks.next(false), None);
}

#[test]
fn a_new_event_while_reading_invalidates_the_reply_and_coalesces_the_follow_up() {
    let mut checks = Checks::default();
    checks.request(Check::Automatic);
    let previous = checks.revision;
    for _ in 0..3 {
        checks.request(Check::Questions);
    }
    assert!(!checks.finish(Check::Automatic, previous, true));
    assert_eq!(checks.next(false), Some(Check::Automatic));
    assert!(checks.finish(Check::Automatic, checks.revision, true));
    assert!(checks.next(false).is_none());
    checks.request(Check::Questions);
    assert_eq!(checks.next(false), Some(Check::Questions));
}

#[test]
fn visible_setup_receives_status_without_replacing_the_pane() {
    let mut checks = Checks::default();
    checks.request(Check::Questions);
    assert_eq!(checks.next(true), Some(Check::Poll));
    assert!(checks.finish(Check::Poll, checks.revision, false));
    assert!(checks.next(true).is_none());
}

#[test]
fn a_requested_overview_is_delivered_without_consuming_later_notifications() {
    let mut checks = Checks::default();
    let opening = checks.revision;
    checks.request(Check::Questions);
    assert!(checks.finish(Check::Requested, opening, false));
    assert_eq!(checks.next(true), Some(Check::Poll));
    assert_eq!(checks.next(false), Some(Check::Questions));
}
