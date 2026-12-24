use super::*;
use crate::{
    BrowserEvent, BrowserRoute, cookies::Profiles, navigation::Snapshot, platform::Config,
};
use url::Url;

fn browser() -> (Profiles, Events, Receiver<Event>) {
    let mut profiles = Profiles::default();
    let proxy = Proxy {
        profile: "machine".into(),
        base: Url::parse("https://machine.test/").unwrap(),
        web: None,
        username: String::new(),
        password: "fixture-value".into(),
    };
    let (sender, receiver) = async_channel::unbounded();
    let mut events = Events::new(sender, &Config::Browser(proxy.clone()));
    let profile = profiles.get(&proxy.profile);
    events.enable_popups(Rc::new(proxy), profile);
    (profiles, events, receiver)
}

#[test]
fn child_keeps_its_own_early_events_and_inherits_the_opener_policy() {
    let (_profiles, parent, inbox) = browser();
    let frame = Frame::popup(true, false, true);
    assert!(parent.allow_popup(""));
    let request = parent.begin_popup("about:blank", frame).unwrap();
    assert_eq!(request.proxy().profile, "machine");
    let child = request.events();
    assert!(!child.allow("https://site.test/%66ixture-value", Frame::Main));
    assert!(child.allow("https://site.test/?code=private", Frame::Main));
    child.state(Snapshot {
        url: "https://site.test/?code=private".into(),
        ..Default::default()
    });
    assert!(inbox.is_empty());
    assert!(request.submit(|_, _| unreachable!()));
    let Ok(Event::Popup(popup, BrowserLinkDestination::SplitRight)) = inbox.try_recv() else {
        panic!("missing child")
    };
    assert!(popup.active());
    let proxy = &parent.popup.as_ref().unwrap().proxy;
    assert!(popup.belongs_to(proxy));
    assert!(!popup.belongs_to(&Rc::new(proxy.as_ref().clone())));
    assert!(
        matches!(popup.receiver.try_recv(), Ok(Event::State(state)) if state.url == "https://site.test/?code=private")
    );
    assert!(popup.receiver.is_empty());
    assert!(child.begin_popup("", frame).is_some());
    child.closed_by_page();
    assert!(!popup.active());
    assert!(matches!(
        popup.receiver.try_recv(),
        Ok(Event::Route(BrowserRoute::Close))
    ));
    assert!(inbox.is_empty());
    assert!(parent.begin_popup("", frame).is_some());
}

#[test]
fn only_native_browser_requests_create_children_and_special_routes_are_consumed_once() {
    let (_profiles, parent, inbox) = browser();
    let frame = Frame::popup(false, false, false);
    for invalid in [
        "javascript:alert(1)",
        "file:///tmp/private",
        "about:srcdoc",
        "data:text/plain,value",
        "https://name@site.test/",
        "https://site.test/%66ixture-value",
        "https://site.test/v1/plugins/apps/private",
        "codevisor://session/invalid",
    ] {
        assert!(parent.begin_popup(invalid, frame).is_none());
    }
    for wrong in [Frame::Main, Frame::Child, Frame::Response] {
        assert!(parent.begin_popup("https://site.test/", wrong).is_none());
    }
    assert!(
        parent
            .begin_popup("https://site.test/?code=private", frame)
            .is_some()
    );
    assert!(inbox.is_empty());
    let id = "e90e88f6-a448-4b20-a9f3-205089c3eec5";
    assert!(
        parent
            .begin_popup(&format!("codevisor://session/{id}"), frame)
            .is_none()
    );
    assert!(
        matches!(inbox.try_recv(), Ok(Event::Emit(BrowserEvent::OpenSession(found))) if found == id)
    );
    assert!(!parent.allow_popup("codevisor://signed-in"));
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Route(BrowserRoute::SignInReturn))
    ));
    assert!(inbox.is_empty());
}

#[test]
fn cancelled_submission_releases_the_native_owner_without_attachment() {
    let (_profiles, parent, inbox) = browser();
    let request = parent
        .begin_popup("", Frame::popup(false, false, false))
        .unwrap();
    let owner = Rc::new(request.events());
    let weak = Rc::downgrade(&owner);
    drop(inbox);
    assert!(!request.submit(move |_, _| {
        drop(owner);
        unreachable!()
    }));
    assert!(weak.upgrade().is_none());
}

#[test]
fn profile_reset_invalidates_pending_children_even_if_the_same_key_reopens() {
    let (mut profiles, parent, inbox) = browser();
    let frame = Frame::popup(false, false, false);
    let request = parent.begin_popup("", frame).unwrap();
    let child = request.events();
    assert!(request.submit(|_, _| unreachable!()));
    let Ok(Event::Popup(popup, _)) = inbox.try_recv() else {
        panic!("missing child")
    };
    assert!(popup.active());
    profiles.retire("machine");
    assert!(profiles.get("machine").is_active());
    assert!(!popup.active());
    assert!(!parent.allow_popup("about:blank"));
    assert!(child.begin_popup("", frame).is_none());
    assert!(!child.allow("https://site.test/", Frame::Main));
    drop(popup);
    assert!(child.sender.is_closed());
}

#[test]
fn a_closed_opener_rejects_late_controllers_and_invalidates_queued_children() {
    let (_profiles, parent, inbox) = browser();
    let frame = Frame::popup(false, false, false);
    let first = parent.begin_popup("", frame).unwrap();
    let second = parent.begin_popup("", frame).unwrap();
    let owner = Rc::new(first.events());
    let weak = Rc::downgrade(&owner);
    assert!(first.submit(move |_, _| {
        drop(owner);
        unreachable!()
    }));
    let Ok(Event::Popup(pending, _)) = inbox.try_recv() else {
        panic!("missing child")
    };
    assert!(pending.active());
    parent.closed_by_page();
    assert!(!pending.active());
    let _late = second.events();
    assert!(!second.submit(|_, _| unreachable!()));
    drop(pending);
    assert!(weak.upgrade().is_none());
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Route(BrowserRoute::Close))
    ));
    assert!(inbox.is_empty());
}

#[test]
fn a_stalled_attachment_is_cancelled_instead_of_dropping_navigation_events() {
    let (_profiles, parent, inbox) = browser();
    let request = parent
        .begin_popup("", Frame::popup(false, false, false))
        .unwrap();
    let child = request.events();
    assert!(request.submit(|_, _| unreachable!()));
    let Ok(Event::Popup(pending, _)) = inbox.try_recv() else {
        panic!("missing child")
    };
    for _ in 0..MAX_PENDING_EVENTS {
        child.state(Snapshot::default());
    }
    assert!(pending.active());
    child.state(Snapshot::default());
    assert!(!pending.active());
    assert_eq!(pending.receiver.len(), MAX_PENDING_EVENTS);
    assert!(parent.allow_popup(""));
}

#[test]
fn without_a_popup_handler_only_shareable_links_use_the_existing_route() {
    let (_profiles, mut parent, inbox) = browser();
    parent.popup = None;
    let frame = Frame::popup(true, false, false);
    for url in [
        "",
        "about:blank",
        "https://site.test/?code=private",
        "http://proxy.localhost:4321/page",
    ] {
        assert!(parent.begin_popup(url, frame).is_none());
    }
    assert!(
        matches!(inbox.try_recv(), Ok(Event::Route(BrowserRoute::OpenLink {
        url, destination: BrowserLinkDestination::BackgroundTab,
    })) if url == "http://localhost:4321/page")
    );
    assert!(inbox.is_empty());
}
