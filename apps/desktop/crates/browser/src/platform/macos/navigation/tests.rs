use super::super::{cvb_error, cvb_load_error, cvb_page_closed};
use super::{cvb_allow, cvb_allow_popup, cvb_redirect_form, string};
use crate::{
    BrowserLinkDestination, BrowserRoute,
    cookies::Profiles,
    navigation::Proxy,
    platform::{Config, Event, Events, Failure},
};
use std::{
    ffi::{CStr, c_char, c_void},
    ptr,
    rc::Rc,
};
use url::Url;

fn browser() -> (Profiles, Events, async_channel::Receiver<Event>) {
    let proxy = Proxy {
        profile: "example".into(),
        web: None,
        base: Url::parse("https://machine.test/").unwrap(),
        username: String::new(),
        password: String::new(),
    };
    let mut profiles = Profiles::default();
    let profile = profiles.get(&proxy.profile);
    let (sender, receiver) = async_channel::unbounded();
    let mut events = Events::new(sender, &Config::Browser(proxy.clone()));
    events.enable_popups(Rc::new(proxy), profile);
    (profiles, events, receiver)
}

#[test]
fn webkit_preview_allows_only_about_blank_main_frame_actions_and_responses() {
    let (sender, inbox) = async_channel::unbounded();
    let events = Events::new(sender, &Config::Preview(crate::platform::Preview::Html));
    let allow =
        |url: &CStr, frame| unsafe { cvb_allow(&events, url.as_ptr(), frame, false, false, false) };
    for frame in [0, 3] {
        assert!(allow(c"about:blank", frame));
        assert!(allow(c"about:blank#section", frame));
        assert!(!allow(c"about:srcdoc", frame));
        assert!(!allow(c"about:srcdoc#section", frame));
        assert!(!allow(c"https://example.test/", frame));
    }
    for frame in [1, 2, u32::MAX] {
        assert!(!allow(c"about:blank", frame));
        assert!(!allow(c"about:blank#section", frame));
        assert!(!allow(c"about:srcdoc", frame));
    }
    assert!(!unsafe { cvb_allow(&events, ptr::null(), 0, false, false, false) });
    assert!(inbox.is_empty());
}

#[test]
fn failed_provisional_navigation_reports_its_own_address_for_retry() {
    let (_profiles, browser, inbox) = browser();
    unsafe {
        cvb_load_error(
            &browser,
            -1005,
            c"http://proxy.localhost:4500/second".as_ptr(),
        );
    }
    let Ok(Event::FailedAt(Failure::Interrupted, target)) = inbox.try_recv() else {
        panic!();
    };
    assert_eq!(target.as_str(), "http://localhost:4500/second");
    unsafe { cvb_load_error(&browser, -1200, ptr::null()) };
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Failed(Failure::Insecure))
    ));
}

#[test]
fn webkit_preview_failures_do_not_misreport_a_network_error() {
    let (sender, inbox) = async_channel::unbounded();
    let events = Events::new(sender, &Config::Preview(crate::platform::Preview::Html));
    cvb_error(&events, -1);
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Failed(Failure::Unavailable))
    ));
    cvb_error(&events, -2);
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Failed(Failure::Terminated))
    ));

    let (_profiles, browser, inbox) = browser();
    cvb_error(&browser, -1);
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Failed(Failure::Network))
    ));
}

#[test]
fn webkit_preflight_routes_only_detached_public_links_and_preserves_placement() {
    let (_profiles, events, inbox) = browser();
    let allow = |url: &CStr, mounted| unsafe {
        cvb_allow_popup(&events, url.as_ptr(), mounted, true, false, true)
    };
    let link = c"http://proxy.localhost:8765/page";
    for url in [
        c"",
        c"about:blank",
        c"https://example.test/?code=private",
        link,
    ] {
        assert!(allow(url, true));
        assert!(!allow(url, false));
    }
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Route(BrowserRoute::OpenLink {
            url,
            destination: BrowserLinkDestination::SplitRight,
        })) if url == "http://localhost:8765/page"
    ));
    assert!(inbox.is_empty());
    cvb_page_closed(&events);
    assert!(!allow(link, true));
    assert!(!allow(link, false));
    assert!(matches!(
        inbox.try_recv(),
        Ok(Event::Route(BrowserRoute::Close))
    ));
    assert!(inbox.is_empty());
}

#[test]
fn loopback_post_changes_only_the_native_request_target_without_queueing_a_get() {
    unsafe extern "C" fn redirect(request: *mut c_void, url: *const c_char) {
        unsafe { *request.cast::<String>() = string(url) };
    }

    let (_profiles, events, inbox) = browser();
    let mut target = String::new();
    let request = ptr::from_mut(&mut target).cast();
    let rewrite =
        |url: &CStr| unsafe { cvb_redirect_form(&events, url.as_ptr(), request, redirect) };
    assert!(rewrite(c"http://127.0.0.1:8765/submit?value=42#done"));
    assert_eq!(
        target,
        "http://ipv4-127-0-0-1.proxy.localhost:8765/submit?value=42#done"
    );
    assert!(!rewrite(
        c"http://ipv4-127-0-0-1.proxy.localhost:8765/submit"
    ));
    assert!(!rewrite(c"https://example.test/submit"));
    assert!(!rewrite(c"http://localhost:8765/v1/plugins/apps/submit"));
    assert!(inbox.is_empty());
}
