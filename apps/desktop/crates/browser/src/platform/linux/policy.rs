use super::*;
use crate::commands::Command;
use webkit2gtk::{
    DownloadExt, LoadEvent, NavigationPolicyDecision, NavigationPolicyDecisionExt, NetworkError,
    PermissionRequestExt, PolicyDecisionExt, PolicyDecisionType, PolicyError,
    ResponsePolicyDecision, ResponsePolicyDecisionExt, URIRequestExt, URIResponseExt,
};

pub(super) fn install(web: &webkit2gtk::WebView, sender: &Events) {
    let plugin = sender.plugin.is_some();
    if plugin {
        web.connect_context_menu(|_, _, _, _| true);
        web.connect_script_dialog(|_, _| true);
        if let Some(context) = web.web_context() {
            context.connect_download_started(|_, download| download.cancel());
        }
    } else {
        let events = sender.clone();
        web.connect_key_press_event(move |_, key| {
            if let Some(command) = shortcut(key) {
                events.send(Event::Key(command));
                return glib::Propagation::Stop;
            }
            glib::Propagation::Proceed
        });
    }
    web.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    let events = sender.clone();
    web.connect_decide_policy(move |_, decision, kind| {
        if let Some(nav) = decision.downcast_ref::<NavigationPolicyDecision>() {
            let uri = nav
                .navigation_action()
                .and_then(|action| action.request())
                .and_then(|req| req.uri())
                .unwrap_or_default();
            // GTK does not tag navigation actions as main-frame. Keep the
            // server's sandboxed frame loads separate from the shell policy.
            let frame = if kind == PolicyDecisionType::NewWindowAction {
                Frame::Popup
            } else if plugin && is_embedded(&uri) {
                Frame::Child
            } else {
                Frame::Main
            };
            if !events.allow(&uri, frame) {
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
    let events = sender.clone();
    web.connect_load_failed(move |_, _, _, error| {
        if !error.matches(NetworkError::Cancelled)
            && !error.matches(PolicyError::FrameLoadInterruptedByPolicyChange)
        {
            use gtk::gio::IOErrorEnum;
            let reason = if error.matches(soup::SessionError::TooManyRedirects) {
                Failure::Redirects
            } else {
                match error.kind::<IOErrorEnum>() {
                    Some(IOErrorEnum::TimedOut) => Failure::Timeout,
                    Some(IOErrorEnum::HostNotFound) => Failure::Dns,
                    Some(IOErrorEnum::NetworkUnreachable) => Failure::Offline,
                    Some(IOErrorEnum::ConnectionRefused) => Failure::Refused,
                    _ => Failure::Network,
                }
            };
            events.send(Event::Failed(reason));
        }
        true
    });
    let events = sender.clone();
    web.connect_load_failed_with_tls_errors(move |_, _, _, _| {
        events.send(Event::Failed(Failure::Certificate));
        true
    });
    let events = sender.clone();
    web.connect_web_process_terminated(move |_, _| events.send(Event::Failed(Failure::Terminated)));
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

fn snapshot(view: &webkit2gtk::WebView, events: &Events, loading: bool) {
    events.state(Snapshot {
        url: view.uri().unwrap_or_default().to_string(),
        title: WebViewExt::title(view).unwrap_or_default().to_string(),
        back: view.can_go_back(),
        forward: view.can_go_forward(),
        loading,
    });
}

fn shortcut(key: &gdk::EventKey) -> Option<Command> {
    let state = key.state();
    let shift = state.contains(gdk::ModifierType::SHIFT_MASK);
    let name = key.keyval().name()?.to_ascii_lowercase();
    if state.contains(gdk::ModifierType::MOD1_MASK) {
        return match name.as_str() {
            "left" => Some(Command::Back),
            "right" => Some(Command::Forward),
            _ => None,
        };
    }
    if !state.contains(gdk::ModifierType::CONTROL_MASK) {
        return None;
    }
    match name.as_str() {
        "l" => Some(Command::Location),
        "f" => Some(Command::Find),
        "g" => Some(if shift {
            Command::Previous
        } else {
            Command::Next
        }),
        "r" => Some(if shift {
            Command::HardReload
        } else {
            Command::Reload
        }),
        "equal" | "plus" => Some(Command::ZoomIn),
        "minus" => Some(Command::ZoomOut),
        "0" => Some(Command::ZoomReset),
        _ => None,
    }
}
