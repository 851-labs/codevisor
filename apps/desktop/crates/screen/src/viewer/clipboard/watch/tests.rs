use super::{Access, Duration, Instant, Mode, Session, Snapshot};
use crate::{
    clipboard::{Permit, Sharing},
    session::Phase,
};

fn ready() -> Snapshot {
    Snapshot {
        phase: Phase::Live,
        connected_at: Some(Instant::now()),
        selected: Some("desktop".into()),
        request: Some(1),
        access: Access::Granted,
        sharing: Sharing::Off,
        ..Default::default()
    }
}

fn running() -> (Session, Snapshot, Permit) {
    let mut view = ready();
    let mut session = Session::new(&view).unwrap();
    let permit = session.resume(&view).unwrap();
    assert!(session.observe(&view));
    view.sharing = Sharing::Receiving(Mode::Link(permit.clone()), None);
    assert!(session.observe(&view));
    (session, view, permit)
}

#[test]
fn blur_revokes_the_old_permit_before_a_new_request_can_resume() {
    let (mut session, mut view, old) = running();
    assert!(old.active(&view));
    session.control = None;
    assert!(!old.active(&view));
    assert!(session.resume(&view).is_none());
    view.sharing = Sharing::Off;
    view.request = None;
    view.access = Access::Viewing;
    assert!(session.observe(&view));
    assert!(session.resume(&view).is_none());
    view.request = Some(2);
    view.access = Access::Requesting;
    assert!(session.resume(&view).is_none());
    view.access = Access::Granted;
    let new = session.resume(&view).unwrap();
    view.sharing = Sharing::Receiving(Mode::Link(new.clone()), None);
    assert!(session.observe(&view));
    assert!(new.active(&view));
    assert!(!old.active(&view));
}

#[test]
fn a_disconnected_channel_new_display_or_denied_request_cannot_resume() {
    let (mut session, view, _) = running();
    session.control = None;
    let mut variants = [
        view.clone(),
        view.clone(),
        view.clone(),
        view.clone(),
        view.clone(),
    ];
    variants[0].selected = Some("other".into());
    variants[1].connected_at = Some(session.start + Duration::from_millis(1));
    variants[2].phase = Phase::Reconnecting;
    variants[3].sharing = Sharing::Unavailable;
    variants[4].access = Access::Denied("Another viewer".into());
    for view in variants {
        assert!(!session.observe(&view));
        assert!(session.resume(&view).is_none());
    }
}

#[test]
fn a_superseded_grant_or_receive_only_mode_ends_a_running_link() {
    let (mut session, mut view, _) = running();
    view.request = Some(2);
    assert!(!session.observe(&view));
    view.request = Some(1);
    view.sharing = Sharing::Receiving(Mode::Receive(1), None);
    assert!(!session.observe(&view));
    view.sharing = Sharing::Off;
    assert!(!session.observe(&view));
}

#[test]
fn busy_channels_and_unconfirmed_starts_do_not_become_active() {
    let mut view = ready();
    let mut session = Session::new(&view).unwrap();
    view.clipboard_busy = true;
    assert!(session.resume(&view).is_none());
    view.clipboard_busy = false;
    let permit = session.resume(&view).unwrap();
    assert!(!permit.active(&view));
    session.control.as_mut().unwrap().since -= Duration::from_secs(4);
    assert!(!session.observe(&view));
    view.connected_at = None;
    assert!(Session::new(&view).is_none());
}
