use anyhow::{Context, Result, ensure};
use gpui::{App, Bounds, Global, Pixels, Task, Window};
use gtk::{
    gdk,
    glib::{
        self,
        translate::{ToGlibPtr, from_glib_full},
    },
    prelude::*,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    cell::Cell,
    rc::{Rc, Weak},
    time::Duration,
};
use url::Url;
use webkit2gtk::{
    DownloadExt, NavigationPolicyDecision, NavigationPolicyDecisionExt, PermissionRequestExt,
    PolicyDecisionExt, PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt,
    URIRequestExt, WebContext, WebContextExt, WebView, WebViewExt,
};

#[link(name = "gdk-3")]
unsafe extern "C" {
    fn gdk_x11_window_foreign_new_for_display(
        display: *mut gdk::ffi::GdkDisplay,
        xid: std::ffi::c_ulong,
    ) -> *mut gdk::ffi::GdkWindow;
}

struct Pump(Weak<Task<()>>);
impl Global for Pump {}

fn pump(cx: &mut App) -> Result<Rc<Task<()>>> {
    if let Some(task) = cx.try_global::<Pump>().and_then(|p| p.0.upgrade()) {
        return Ok(task);
    }
    gtk::init()?;
    let task = Rc::new(cx.spawn(async move |cx| {
        loop {
            let main = glib::MainContext::default();
            for _ in 0..16 {
                if !main.iteration(false) {
                    break;
                }
            }
            cx.background_executor()
                .timer(Duration::from_millis(12))
                .await;
        }
    }));
    cx.set_global(Pump(Rc::downgrade(&task)));
    Ok(task)
}

pub(super) struct Child {
    host: gtk::Window,
    web: WebView,
    geometry: Cell<Option<[i32; 4]>>,
    unsupported: Rc<Cell<bool>>,
    _parent: gdk::Window,
    _pump: Rc<Task<()>>,
}

impl Child {
    pub fn new(page: Url, window: &mut Window, cx: &mut App) -> Result<Self> {
        let handle = HasWindowHandle::window_handle(window)
            .map_err(|_| anyhow::anyhow!("Missing window handle"))?;
        let xid = match handle.as_raw() {
            RawWindowHandle::Xcb(h) => h.window.get().into(),
            RawWindowHandle::Xlib(h) => h.window,
            _ => anyhow::bail!("WebKitGTK requires an X11 parent"),
        };
        let task = pump(cx)?;
        let display = gdk::Display::default().context("Missing GDK display")?;
        ensure!(
            display.type_().name().contains("X11"),
            "Missing X11 display"
        );
        // SAFETY: Only the returned GDK wrapper is owned. GPUI retains the X11 window.
        let parent: Option<gdk::Window> = unsafe {
            from_glib_full(gdk_x11_window_foreign_new_for_display(
                display.to_glib_none().0,
                xid,
            ))
        };
        let parent = parent.context("Missing X11 parent")?;
        let host = gtk::Window::new(gtk::WindowType::Popup);
        host.set_decorated(false);
        host.set_focus_on_map(false);
        let context = WebContext::new_ephemeral();
        context.connect_download_started(|_, download| download.cancel());
        let settings = webkit2gtk::Settings::builder()
            .enable_javascript(page.path().ends_with(".html"))
            .media_playback_requires_user_gesture(true)
            .build();
        let web = WebView::builder()
            .web_context(&context)
            .settings(&settings)
            .build();
        let unsupported = Rc::new(Cell::new(false));
        restrict(&web, &host, page.clone(), unsupported.clone());
        host.add(&web);
        host.realize();
        let child = host.window().context("Missing preview window")?;
        child.reparent(&parent, 0, 0);
        let mut events = child.events();
        events.remove(gdk::EventMask::KEY_PRESS_MASK | gdk::EventMask::KEY_RELEASE_MASK);
        child.set_events(events);
        web.load_uri(page.as_str());
        Ok(Self {
            host,
            web,
            geometry: Cell::new(None),
            unsupported,
            _parent: parent,
            _pump: task,
        })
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
        self.host.close();
    }
}
