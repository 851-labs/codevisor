use super::*;
use gtk::glib::translate::ToGlibPtr;
use std::cell::Cell;
use webkit2gtk::{
    DownloadExt, LoadEvent, NavigationPolicyDecision, NavigationPolicyDecisionExt, NetworkError,
    PermissionRequestExt, PolicyDecisionExt, PolicyDecisionType, PolicyError,
    ResponsePolicyDecision, ResponsePolicyDecisionExt, URIRequestExt, URIResponseExt,
};

pub(super) fn proxy_auth(
    web: &webkit2gtk::WebView,
    proxy: &crate::navigation::Proxy,
    events: &Events,
) {
    use webkit2gtk::{
        AuthenticationRequestExt, AuthenticationScheme, Credential, CredentialPersistence,
    };

    let host = proxy.base.host_str().unwrap_or_default().to_owned();
    let port = proxy.base.port_or_known_default().map(u32::from);
    let credentials = Credential::new(
        &proxy.username,
        &proxy.password,
        CredentialPersistence::ForSession,
    );
    let events = events.clone();
    web.connect_authenticate(move |_, request| {
        if !request.is_for_proxy() {
            return false;
        }
        let matching = request
            .host()
            .is_some_and(|h| h.eq_ignore_ascii_case(&host))
            && Some(request.port()) == port
            && request.scheme() == AuthenticationScheme::HttpBasic;
        if !matching || request.is_retry() {
            request.cancel();
            events.send(Event::Failed(Failure::Unauthorized));
            return true;
        }
        unsafe {
            webkit2gtk_sys::webkit_authentication_request_authenticate(
                request.to_glib_none().0,
                credentials.to_glib_none().0,
            );
        }
        true
    });
}

pub(super) fn install(
    web: &webkit2gtk::WebView,
    sender: &Events,
    initial: Option<popup::Navigation>,
) {
    if sender.plugin.is_some() || sender.is_preview() {
        web.connect_context_menu(|_, _, _, _| true);
        web.connect_script_dialog(|_, _| true);
        if let Some(context) = web.web_context() {
            context.connect_download_started(|_, download| download.cancel());
        }
    } else {
        link_menu(web, sender.clone());
    }
    web.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    if sender.is_preview() {
        preview::install(web, sender);
    } else {
        browsing(web, sender, initial);
    }
    failures(web, sender);
}

fn browsing(web: &webkit2gtk::WebView, sender: &Events, initial: Option<popup::Navigation>) {
    let plugin = sender.plugin.is_some();
    let events = sender.clone();
    web.connect_close(move |_| events.closed_by_page());
    let events = sender.clone();
    let initial = Cell::new(initial);
    web.connect_decide_policy(move |web, decision, kind| {
        if let Some(nav) = decision.downcast_ref::<NavigationPolicyDecision>() {
            let Some(action) = nav.navigation_action() else {
                decision.ignore();
                return true;
            };
            let (navigation, request) = popup::Navigation::read(&action);
            let allowed = if kind == PolicyDecisionType::NewWindowAction {
                navigation.allow_popup(&events, web.parent().is_some())
            } else {
                let method = request.as_ref().and_then(URIRequestExt::http_method);
                match navigation.decide(&events, &initial, method.as_deref()) {
                    popup::Decision::Allow => true,
                    popup::Decision::Ignore => false,
                    popup::Decision::Post(target) => {
                        decision.ignore();
                        if let Some(request) = request {
                            request.set_uri(target.as_str());
                            web.load_request(&request);
                        }
                        return true;
                    }
                }
            };
            if !allowed {
                decision.ignore();
                return true;
            }
        }
        if let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>()
            && response.is_main_frame_main_resource()
            && let Some(http) = response.response()
        {
            let uri = http.uri().unwrap_or_default();
            if !events.allow(&uri, Frame::Response) {
                decision.ignore();
                return true;
            }
            let status = http.status_code();
            if !plugin
                && Failure::empty_gateway(
                    status,
                    http.http_headers()
                        .and_then(|headers| headers.one("Content-Length"))
                        .as_deref(),
                )
            {
                events.failed_load(Failure::Http(502), &uri);
                decision.ignore();
                return true;
            }
            let attachment = http
                .http_headers()
                .and_then(|headers| headers.one("Content-Disposition"))
                .is_some_and(|header| {
                    header
                        .split(';')
                        .next()
                        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("attachment"))
                });
            if !plugin && (!response.is_mime_type_supported() || attachment) {
                decision.download();
                return true;
            }
            if plugin && status >= 400 {
                decision.ignore();
                events.send(Event::Failed(if status == 401 {
                    Failure::Unauthorized
                } else {
                    Failure::Http(status as u16)
                }));
                return true;
            }
        }
        false
    });
    let events = sender.clone();
    web.connect_load_changed(move |web, state| {
        snapshot(web, &events, state != LoadEvent::Finished)
    });
    let events = sender.clone();
    web.connect_title_notify(move |web| snapshot(web, &events, web.is_loading()));
    let events = sender.clone();
    web.connect_uri_notify(move |web| snapshot(web, &events, web.is_loading()));
}

fn failures(web: &webkit2gtk::WebView, sender: &Events) {
    let events = sender.clone();
    web.connect_load_failed(move |_, _, uri, error| {
        load_failed(&events, uri, error);
        true
    });
    let events = sender.clone();
    web.connect_load_failed_with_tls_errors(move |_, _, _, _| {
        if !events.is_preview() {
            events.send(Event::Failed(Failure::Certificate));
        }
        true
    });
    let events = sender.clone();
    web.connect_web_process_terminated(move |_, _| events.send(Event::Failed(Failure::Terminated)));
}

fn load_failed(events: &Events, uri: &str, error: &glib::Error) {
    use gtk::gio::IOErrorEnum;

    if error.matches(NetworkError::Cancelled)
        || error.matches(IOErrorEnum::Cancelled)
        || error.matches(PolicyError::FrameLoadInterruptedByPolicyChange)
    {
        return;
    }
    let reason = if events.is_preview() {
        if !uri.is_empty() && !events.allow(uri, Frame::Main) {
            return;
        }
        Failure::Unavailable
    } else if error.matches(soup::SessionError::TooManyRedirects) {
        Failure::Redirects
    } else {
        match error.kind::<IOErrorEnum>() {
            Some(IOErrorEnum::TimedOut) => Failure::Timeout,
            Some(IOErrorEnum::HostNotFound) => Failure::Dns,
            Some(IOErrorEnum::NotConnected) => Failure::Offline,
            Some(IOErrorEnum::HostUnreachable | IOErrorEnum::NetworkUnreachable) => {
                Failure::Unreachable
            }
            Some(IOErrorEnum::BrokenPipe) => Failure::Interrupted,
            Some(IOErrorEnum::ConnectionRefused) => Failure::Refused,
            _ => Failure::Network,
        }
    };
    events.failed_load(reason, uri);
}

fn link_menu(web: &webkit2gtk::WebView, events: Events) {
    use crate::platform::links::LINK_MENU;
    use webkit2gtk::{
        ContextMenuAction, ContextMenuExt, ContextMenuItem, ContextMenuItemExt, HitTestResultExt,
    };

    web.connect_context_menu(move |_, menu, _, hit| {
        let Some(link) = hit.link_uri().and_then(|uri| events.link(&uri)) else {
            return false;
        };
        for item in menu.items() {
            if matches!(
                item.stock_action(),
                ContextMenuAction::OpenLinkInNewWindow | ContextMenuAction::CopyLinkToClipboard
            ) {
                menu.remove(&item);
            }
        }
        if !menu.items().is_empty() {
            menu.prepend(&ContextMenuItem::new_separator());
        }
        for (index, (label, action)) in LINK_MENU.into_iter().enumerate() {
            let item = gtk::gio::SimpleAction::new(&format!("codevisor-link-{index}"), None);
            let events = events.clone();
            let link = link.clone();
            item.connect_activate(move |_, _| {
                let shift = gtk::current_event_state()
                    .is_some_and(|state| state.contains(gtk::gdk::ModifierType::SHIFT_MASK));
                events.link_action(&link, action, shift);
            });
            menu.insert(
                &ContextMenuItem::from_gaction(&item, label, None),
                index as i32,
            );
        }
        false
    });
}

fn snapshot(view: &webkit2gtk::WebView, events: &Events, loading: bool) {
    events.state(Snapshot {
        url: view.uri().unwrap_or_default().to_string(),
        title: WebViewExt::title(view).unwrap_or_default().to_string(),
        back: view.can_go_back(),
        forward: view.can_go_forward(),
        loading,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_current_navigation_failures_have_retry_addresses() {
        let (sender, messages) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: None,
            popup: None,
            preview: None,
        };
        let url = "http://proxy.localhost:4312/second";
        let failure = |kind| load_failed(&events, url, &glib::Error::new(kind, "network"));
        use gtk::gio::IOErrorEnum;
        failure(IOErrorEnum::Cancelled);
        assert!(messages.is_empty());
        for (kind, failure_type) in [
            (IOErrorEnum::ConnectionRefused, Failure::Refused),
            (IOErrorEnum::NetworkUnreachable, Failure::Unreachable),
            (IOErrorEnum::BrokenPipe, Failure::Interrupted),
        ] {
            failure(kind);
            let Ok(Event::FailedAt(reason, url)) = messages.try_recv() else {
                panic!()
            };
            assert_eq!(reason, failure_type);
            assert_eq!(url.as_str(), "http://localhost:4312/second");
        }
    }

    #[test]
    fn preview_replacements_and_blocked_navigations_do_not_fail_the_current_document() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events::new(sender, &Config::Preview(crate::platform::Preview::Html));
        for error in [
            glib::Error::new(NetworkError::Cancelled, "replaced"),
            glib::Error::new(gtk::gio::IOErrorEnum::Cancelled, "cancelled"),
            glib::Error::new(PolicyError::FrameLoadInterruptedByPolicyChange, "blocked"),
        ] {
            load_failed(&events, "about:blank", &error);
        }
        let failure = glib::Error::new(NetworkError::Failed, "load failed");
        load_failed(&events, "https://site.test", &failure);
        assert!(receiver.is_empty());

        load_failed(&events, "about:blank", &failure);
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Failed(Failure::Unavailable))
        ));
        assert!(receiver.is_empty());
    }
}
