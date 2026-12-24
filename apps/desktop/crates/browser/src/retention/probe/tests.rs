use super::Tracker;

#[test]
fn interrupted_probe_cannot_answer_a_later_request() {
    let mut tracker = Tracker::default();
    let (first, mut old) = tracker.start();
    let (second, mut current) = tracker.start();
    assert!(old.try_recv().is_err());
    tracker.complete(first, true);
    assert_eq!(current.try_recv(), Ok(None));
    tracker.complete(second, false);
    tracker.complete(second, true);
    assert_eq!(current.try_recv(), Ok(Some(false)));
}

#[test]
fn navigation_and_visibility_changes_cancel_the_active_probe() {
    let mut tracker = Tracker::default();
    let activity = tracker.activity;
    let (version, mut reply) = tracker.start();
    tracker.invalidate();
    tracker.complete(version, true);
    assert_ne!(tracker.activity, activity);
    assert!(reply.try_recv().is_err());
    let (version, mut reply) = tracker.start();
    tracker.complete(version, true);
    assert_eq!(reply.try_recv(), Ok(Some(true)));
}

#[test]
fn popup_or_developer_tools_protects_the_current_session_only() {
    let mut tracker = Tracker::default();
    let (revision, mut reply) = tracker.start();
    tracker.protect();
    tracker.invalidate();
    assert!(tracker.protected);
    assert!(reply.try_recv().is_err());
    tracker.reset();
    assert!(!tracker.protected);
    let (_, mut replacement) = tracker.start();
    tracker.complete(revision, true);
    assert_eq!(replacement.try_recv(), Ok(None));
}
