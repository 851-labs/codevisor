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
    assert!(tracker.protected());
    assert!(reply.try_recv().is_err());
    tracker.reset();
    assert!(!tracker.protected());
    let (_, mut replacement) = tracker.start();
    tracker.complete(revision, true);
    assert_eq!(replacement.try_recv(), Ok(None));
}

#[test]
fn downloads_exclude_only_their_page_until_the_last_request_finishes() {
    let mut source = Tracker::default();
    let idle = Tracker::default();
    let (revision, mut probe) = source.start();
    let receiving = source.download();
    source.complete(revision, true);
    assert!(probe.try_recv().is_err());
    let pending = source.download();
    assert!(source.protected());
    assert!(!idle.protected());
    drop(receiving);
    assert!(source.protected());
    drop(pending);
    assert!(!source.protected());
}

#[test]
fn an_old_transfer_cannot_pin_or_release_a_replacement_page() {
    let mut page = Tracker::default();
    let previous = page.download();
    page.reset();
    assert!(!page.protected());
    let current = page.download();
    drop(previous);
    assert!(page.protected());
    page.protect();
    drop(current);
    assert!(page.protected());
}
