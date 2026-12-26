use super::{Config, Events, Frame, web_view};
use gpui::Task;
use gtk::{gdk::ModifierType, glib, prelude::*};
use std::{cell::Cell, rc::Rc};
use url::Url;
use webkit2gtk::{
    NavigationAction, NavigationType, URIRequest, URIRequestExt, WebView, WebViewExt,
};

#[derive(PartialEq, Eq)]
pub(super) struct Navigation {
    uri: glib::GString,
    modified: Option<Frame>,
}

pub(super) enum Decision {
    Allow,
    Ignore,
    Post(Url),
}

pub(super) fn install(web: &WebView, events: &Events, pump: Rc<Task<()>>) {
    let events = events.clone();
    web.connect_create(move |parent, action| {
        let (navigation, _) = Navigation::read(action);
        if !navigation.allow_popup(&events, parent.parent().is_some()) {
            return None;
        }
        let request = events.begin_popup(&navigation.uri, navigation.popup_frame())?;
        let context = parent.context()?;
        let page = web_view(
            &Config::Browser(request.proxy().clone()),
            &context,
            request.events(),
            Some((parent, navigation)),
            &pump,
        )
        .ok()?;
        wait_for_webkit(&page.web);
        let widget = page.web.clone().upcast::<gtk::Widget>();
        let pump = pump.clone();
        request
            .submit(move |window, cx| page.attach(window, cx, pump))
            .then_some(widget)
    });
}

fn wait_for_webkit(web: &WebView) {
    web.set_no_show_all(true);
    web.connect_ready_to_show(|web| {
        web.set_no_show_all(false);
        if web.parent().is_some_and(|host| host.is_visible()) {
            web.show();
        }
    });
}

impl Navigation {
    pub(super) fn read(action: &NavigationAction) -> (Self, Option<URIRequest>) {
        let request = action.request();
        let uri = request
            .as_ref()
            .and_then(URIRequestExt::uri)
            .unwrap_or_default();
        let navigation = Self::new(
            uri,
            action.navigation_type(),
            ModifierType::from_bits_truncate(action.modifiers()),
            action.mouse_button(),
        );
        (navigation, request)
    }

    fn new(uri: glib::GString, kind: NavigationType, modifiers: ModifierType, button: u32) -> Self {
        let modifiers = if kind == NavigationType::LinkClicked {
            modifiers
        } else {
            ModifierType::empty()
        };
        let tab = modifiers.contains(ModifierType::CONTROL_MASK) || button == 2;
        let shift = modifiers.contains(ModifierType::SHIFT_MASK);
        let alt = modifiers.contains(ModifierType::MOD1_MASK);
        Self {
            uri,
            modified: (tab || shift).then(|| Frame::popup(tab, shift, alt)),
        }
    }

    fn popup_frame(&self) -> Frame {
        self.modified
            .unwrap_or_else(|| Frame::popup(false, false, false))
    }

    pub(super) fn allow_popup(&self, events: &Events, mounted: bool) -> bool {
        if !events.allow_popup(&self.uri) {
            return false;
        }
        if !mounted || events.popup.is_none() {
            events.allow(&self.uri, self.popup_frame());
            return false;
        }
        true
    }

    pub(super) fn decide(
        &self,
        events: &Events,
        initial: &Cell<Option<Self>>,
        method: Option<&str>,
    ) -> Decision {
        if method == Some("POST")
            && let Some(target) = events.post_target(&self.uri)
        {
            initial.take();
            return Decision::Post(target);
        }
        if self.allow(events, initial) {
            Decision::Allow
        } else {
            Decision::Ignore
        }
    }

    fn allow(&self, events: &Events, initial: &Cell<Option<Self>>) -> bool {
        let opening = initial.take();
        if self.uri.is_empty()
            && opening
                .as_ref()
                .is_some_and(|request| matches!(request.uri.as_str(), "" | "about:blank"))
        {
            return events.allow("about:blank", Frame::Main);
        }
        if opening.as_ref() != Some(self)
            && let Some(frame) = self.modified
        {
            return events.allow(&self.uri, frame);
        }
        let frame = if events.plugin.is_some() && is_embedded(&self.uri) {
            Frame::Child
        } else {
            Frame::Main
        };
        events.allow(&self.uri, frame)
    }
}

fn is_embedded(text: &str) -> bool {
    text == "about:srcdoc"
        || text == "about:blank"
        || Url::parse(text).is_ok_and(|u| {
            (u.path().starts_with("/v1/plugins/apps/")
                || u.path().starts_with("/v1/plugins/panes/"))
                && u.path().ends_with("/frame")
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        BrowserLinkDestination::*, BrowserRoute, cookies::Profiles, navigation::Proxy,
        platform::Event,
    };

    fn browser() -> (Events, async_channel::Receiver<Event>) {
        let (sender, inbox) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: None,
            preview: None,
            popup: None,
        };
        (events, inbox)
    }

    #[test]
    fn only_mounted_browsers_with_an_adopter_leave_new_windows_to_webkit() {
        let (mut events, inbox) = browser();
        let proxy = Proxy {
            profile: "fixture".into(),
            base: Url::parse("https://machine.test/").unwrap(),
            web: None,
            username: String::new(),
            password: String::new(),
        };
        let link = Navigation::new(
            "http://proxy.localhost:8080/docs".into(),
            NavigationType::LinkClicked,
            ModifierType::CONTROL_MASK | ModifierType::MOD1_MASK,
            1,
        );
        let fallback = || {
            assert!(matches!(
                inbox.try_recv(),
                Ok(Event::Route(BrowserRoute::OpenLink { url, destination: SplitRight }))
                    if url == "http://localhost:8080/docs"
            ));
            assert!(inbox.is_empty());
        };
        assert!(!link.allow_popup(&events, true));
        fallback();
        let mut profiles = Profiles::default();
        let profile = profiles.get(&proxy.profile);
        events.enable_popups(Rc::new(proxy), profile);
        assert!(!link.allow_popup(&events, false));
        fallback();
        assert!(link.allow_popup(&events, true));
        for uri in ["", "about:blank"] {
            let blank =
                Navigation::new(uri.into(), NavigationType::Other, ModifierType::empty(), 0);
            assert!(blank.allow_popup(&events, true));
        }
        let form = Navigation::new(
            "https://site.test/submit?state=private".into(),
            NavigationType::FormSubmitted,
            ModifierType::CONTROL_MASK,
            1,
        );
        assert!(!form.allow_popup(&events, false));
        assert!(form.allow_popup(&events, true));
        assert!(form.allow(&events, &Cell::new(None)));
        profiles.retire("fixture");
        assert!(!link.allow_popup(&events, true));
        assert!(inbox.is_empty());
    }

    #[test]
    fn loopback_post_uses_the_existing_request_instead_of_opening_a_get() {
        let (events, inbox) = browser();
        let form = |uri: &str| {
            Navigation::new(
                uri.into(),
                NavigationType::FormSubmitted,
                ModifierType::empty(),
                1,
            )
        };
        let uri = "http://127.0.0.1:4000/post?foo=1#result";
        let initial = Cell::new(Some(form(uri)));
        let decision = form(uri).decide(&events, &initial, Some("POST"));
        assert!(
            inbox.is_empty(),
            "The form must not queue a URL-only navigation"
        );
        assert!(initial.take().is_none());
        let Decision::Post(target) = decision else {
            panic!("Expected a native POST through the workspace proxy")
        };
        assert_eq!(
            target.as_str(),
            "http://ipv4-127-0-0-1.proxy.localhost:4000/post?foo=1#result"
        );
        for action in [target.as_str(), "https://example.test/submit"] {
            assert!(matches!(
                form(action).decide(&events, &initial, Some("POST")),
                Decision::Allow
            ));
        }
        for action in [
            "http://localhost/v1/plugins/apps/submit",
            "http://user@localhost/",
        ] {
            assert!(matches!(
                form(action).decide(&events, &initial, Some("POST")),
                Decision::Ignore
            ));
        }
        assert!(inbox.is_empty());
        assert!(matches!(
            form(uri).decide(&events, &initial, Some("GET")),
            Decision::Ignore
        ));
        assert!(matches!(inbox.try_recv(), Ok(Event::Navigate(url)) if url == target));
        assert!(inbox.is_empty());
    }

    #[test]
    fn the_child_consumes_the_opening_click_once_and_still_routes_later_clicks() {
        let (events, inbox) = browser();
        let control = ModifierType::CONTROL_MASK;
        let shift = ModifierType::SHIFT_MASK;
        for (keys, button, expected) in [
            (control, 1, BackgroundTab),
            (ModifierType::empty(), 2, BackgroundTab),
            (control | shift, 1, ForegroundTab),
            (shift, 1, Window),
        ] {
            let click =
                |uri: &str| Navigation::new(uri.into(), NavigationType::LinkClicked, keys, button);
            let initial = Cell::new(Some(click("https://site.test/open")));
            let link = click("https://site.test/open");
            assert!(link.allow(&events, &initial));
            assert!(inbox.is_empty());
            assert!(!link.allow(&events, &initial));
            assert!(matches!(
                inbox.try_recv(),
                Ok(Event::Route(BrowserRoute::OpenLink { destination, .. })) if destination == expected
            ));
            initial.set(Some(click("https://site.test/other")));
            assert!(!link.allow(&events, &initial));
            assert!(matches!(
                inbox.try_recv(),
                Ok(Event::Route(BrowserRoute::OpenLink { url, .. })) if url == "https://site.test/open"
            ));
        }
    }

    #[test]
    fn empty_navigation_only_starts_a_blank_child_and_cannot_replace_a_document() {
        let (events, inbox) = browser();
        let blank = || Navigation::new("".into(), NavigationType::Other, ModifierType::empty(), 0);
        let initial = Cell::new(Some(blank()));
        assert!(blank().allow(&events, &initial));
        assert!(!blank().allow(&events, &initial));
        assert!(inbox.is_empty());
    }
}
