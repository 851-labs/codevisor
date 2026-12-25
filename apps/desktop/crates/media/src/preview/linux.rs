use anyhow::{Context, Result};
use desktop_ui::x11;
use gpui::{App, Bounds, Pixels, Window};
use gtk::{gdk, prelude::*};
use std::{cell::Cell, rc::Rc};
use url::Url;
use webkit2gtk::{
    DownloadExt, NavigationPolicyDecision, NavigationPolicyDecisionExt, PermissionRequestExt,
    PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt,
    URIRequestExt, WebContext, WebContextExt, WebView, WebViewExt,
};

pub(super) struct Child {
    host: gtk::Window,
    web: WebView,
    geometry: Cell<Option<[i32; 4]>>,
    unsupported: Rc<Cell<bool>>,
    _child: Rc<x11::Child>,
}

impl Child {
    pub fn new(file: &super::File, window: &mut Window, cx: &mut App) -> Result<Self> {
        let page = file.location().context("Missing preview")?;
        let _task = x11::pump(cx)?;
        let context = WebContext::new_ephemeral();
        context.connect_download_started(|_, download| download.cancel());
        let settings = webkit2gtk::Settings::builder()
            .enable_javascript(page.path().ends_with(".html"))
            .enable_media(true)
            .enable_media_stream(false)
            .enable_webrtc(false)
            .media_playback_requires_user_gesture(true)
            .build();
        let web = WebView::builder()
            .web_context(&context)
            .settings(&settings)
            .build();
        let container = x11::Child::new(&web, window, cx)?;
        let host = container.host.as_ref().clone();
        let unsupported = Rc::new(Cell::new(false));
        restrict(&web, &host, page.clone(), unsupported.clone());
        let child = host.window().context("Missing preview window")?;
        let mut events = child.events();
        events.remove(gdk::EventMask::KEY_PRESS_MASK | gdk::EventMask::KEY_RELEASE_MASK);
        child.set_events(events);
        web.load_uri(page.as_str());
        Ok(Self {
            host,
            web,
            geometry: Cell::new(None),
            unsupported,
            _child: container,
        })
    }

    pub fn evaluate(&self, script: &str, response: tokio::sync::oneshot::Sender<String>) {
        use javascriptcore::ValueExt;

        if self.unsupported.get() {
            return;
        }
        self.web.evaluate_javascript(
            script,
            Some("CodevisorFrame"),
            None,
            None::<&gtk::gio::Cancellable>,
            move |result| {
                if let Ok(value) = result
                    && let Some(json) = value.to_json(0)
                {
                    let _ = response.send(json.into());
                }
            },
        );
    }

    pub fn place(&self, bounds: Bounds<Pixels>, scale: f32) {
        if self.unsupported.get() {
            return;
        }
        let scale = scale / self.host.scale_factor() as f32;
        let pixel = |v: Pixels| (f32::from(v) * scale).round() as i32;
        let rect = [
            pixel(bounds.left()),
            pixel(bounds.top()),
            pixel(bounds.size.width).max(1),
            pixel(bounds.size.height).max(1),
        ];
        if self.geometry.replace(Some(rect)) != Some(rect)
            && let Some(window) = self.host.window()
        {
            let [x, y, width, height] = rect;
            self.host.resize(width, height);
            window.move_resize(x, y, width, height);
            self.host.show_all();
        }
    }

    pub fn hide(&self) {
        if self.geometry.take().is_some() {
            self.web.evaluate_javascript(
                super::PAUSE,
                None,
                None,
                None::<&gtk::gio::Cancellable>,
                |_| {},
            );
            self.host.hide();
        }
    }
}

fn restrict(web: &WebView, host: &gtk::Window, page: Url, unsupported: Rc<Cell<bool>>) {
    web.connect_context_menu(|_, _, _, _| true);
    web.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    let weak = host.downgrade();
    web.connect_decide_policy(move |_, decision, kind| {
        if let Some(nav) = decision.downcast_ref::<NavigationPolicyDecision>() {
            let uri = nav
                .navigation_action()
                .and_then(|action| action.request())
                .and_then(|req| req.uri());
            if kind == PolicyDecisionType::NewWindowAction || uri.as_deref() != Some(page.as_str())
            {
                decision.ignore();
                return true;
            }
        }
        if let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>()
            && response.is_main_frame_main_resource()
            && !response.is_mime_type_supported()
        {
            decision.ignore();
            unsupported.set(true);
            if let Some(host) = weak.upgrade() {
                host.hide();
            }
            return true;
        }
        false
    });
}

impl Drop for Child {
    fn drop(&mut self) {
        self.web.stop_loading();
    }
}
