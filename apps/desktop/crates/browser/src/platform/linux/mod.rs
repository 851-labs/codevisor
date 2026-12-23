//! WebKitGTK 4.1 hosted as an X11 child of the GPUI window.
mod cookies;
mod download;
mod policy;

use super::{Action, Config, Event, Events, Failure, Frame, Snapshot};
use anyhow::{Context, Result};
use glib::translate::{ToGlibPtr, from_glib_full};
use gpui::{AnyElement, App, Task, Window, canvas, prelude::*};
use gtk::{gdk, glib, prelude::*};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    collections::HashMap,
    rc::{Rc, Weak},
    time::Duration,
};
use url::Url;
use webkit2gtk::{
    NetworkProxyMode, NetworkProxySettings, UserContentInjectedFrames, UserContentManager,
    UserContentManagerExt, UserScript, UserScriptInjectionTime, WebContext, WebContextExt,
    WebViewExt, WebsiteDataManagerExt,
};

#[link(name = "gdk-3")]
unsafe extern "C" {
    fn gdk_x11_window_foreign_new_for_display(
        display: *mut gdk::ffi::GdkDisplay,
        xid: std::ffi::c_ulong,
    ) -> *mut gdk::ffi::GdkWindow;
}

// X11 starts keyboard delivery at the child under the pointer when its
// parent has focus. Stop selecting keys while typing into GPUI controls.
fn page_input(host: &gtk::Window, enabled: bool) {
    let Some(child) = host.window() else {
        return;
    };
    let mut flags = child.events();
    flags.set(
        gdk::EventMask::KEY_PRESS_MASK | gdk::EventMask::KEY_RELEASE_MASK,
        enabled,
    );
    child.set_events(flags);
    child.display().flush();
}

struct Runtime {
    profiles: HashMap<String, WebContext>,
    pump: Weak<Task<()>>,
}

impl gpui::Global for Runtime {}

fn pump(cx: &mut App) -> Result<Rc<Task<()>>> {
    if !cx.has_global::<Runtime>() {
        gtk::init()?;
        cx.set_global(Runtime {
            profiles: HashMap::new(),
            pump: Weak::new(),
        });
    }
    if let Some(pump) = cx.global::<Runtime>().pump.upgrade() {
        return Ok(pump);
    }
    let pump = Rc::new(cx.spawn(async move |cx| {
        loop {
            let main = glib::MainContext::default();
            for _ in 0..16 {
                if !main.iteration(false) {
                    break;
                }
            }
            cx.background_executor()
                .timer(Duration::from_millis(10))
                .await;
        }
    }));
    cx.global_mut::<Runtime>().pump = Rc::downgrade(&pump);
    Ok(pump)
}

fn context(config: &Config, cx: &mut App) -> Result<WebContext> {
    let Config::Browser(proxy) = config else {
        return Ok(WebContext::new_ephemeral());
    };
    let context = cx
        .global_mut::<Runtime>()
        .profiles
        .entry(proxy.profile.clone())
        .or_insert_with(WebContext::new_ephemeral)
        .clone();
    let mut settings = NetworkProxySettings::new(Some(proxy.base.as_str()), &[]);
    context
        .website_data_manager()
        .context("No WebKit storage")?
        .set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut settings));
    Ok(context)
}

pub struct WebView {
    host: Rc<gtk::Window>,
    web: webkit2gtk::WebView,
    events: Events,
    parent: gdk::Window,
    _pump: Rc<Task<()>>,
    download_handler: Option<glib::SignalHandlerId>,
}

struct Visible(Rc<gtk::Window>);
impl Drop for Visible {
    fn drop(&mut self) {
        self.0.hide();
    }
}

impl Drop for WebView {
    fn drop(&mut self) {
        if let Some(handler) = self.download_handler.take()
            && let Some(context) = self.web.web_context()
        {
            context.disconnect(handler);
        }
        self.web.stop_loading();
        // GTK queues close asynchronously. The last tab also owns the GTK
        // pump, so unmap the X11 child before that pump can stop.
        self.host.hide();
        self.host.close();
        self.host.display().flush();
    }
}

impl WebView {
    pub fn new(config: &Config, events: Events, window: &mut Window, cx: &mut App) -> Result<Self> {
        let handle = HasWindowHandle::window_handle(window)
            .map_err(|_| anyhow::anyhow!("Missing window handle"))?;
        let xid = match handle.as_raw() {
            RawWindowHandle::Xcb(h) => h.window.get().into(),
            RawWindowHandle::Xlib(h) => h.window,
            _ => anyhow::bail!("WebKitGTK requires the X11 backend"),
        };
        let pump = pump(cx)?;
        let context = context(config, cx)?;
        let display = gdk::Display::default().context("Missing GDK display")?;
        anyhow::ensure!(
            display.type_().name().contains("X11"),
            "Expected an X11 display"
        );
        // SAFETY: GDK and GPUI use the same X server. The returned GDK
        // wrapper is owned, while the underlying parent window belongs to GPUI.
        let parent: Option<gdk::Window> = unsafe {
            from_glib_full(gdk_x11_window_foreign_new_for_display(
                display.to_glib_none().0,
                xid,
            ))
        };
        let parent = parent.context("Missing X11 parent")?;
        let host = Rc::new(gtk::Window::new(gtk::WindowType::Popup));
        host.set_decorated(false);
        host.set_focus_on_map(false);
        let manager = UserContentManager::new();
        let web = webkit2gtk::WebView::builder()
            .web_context(&context)
            .user_content_manager(&manager)
            .build();
        let (source, frames) = match config {
            Config::Browser(_) => (
                include_str!("../routing.js").to_string(),
                UserContentInjectedFrames::AllFrames,
            ),
            Config::Plugin {
                launch,
                pane_id,
                dark,
            } => {
                let channel = format!("cv{}", uuid::Uuid::new_v4().simple());
                let sink = events.clone();
                let weak = web.downgrade();
                manager.connect_script_message_received(Some(&channel), move |_, res| {
                    if let Some(view) = weak.upgrade()
                        && let Some(source) = view.uri()
                        && let Some(value) = res.js_value()
                    {
                        sink.message(&source, &value.to_string());
                    }
                });
                anyhow::ensure!(
                    manager.register_script_message_handler(&channel),
                    "Could not install plugin bridge"
                );
                (
                    launch.install_script(pane_id, *dark, &channel),
                    UserContentInjectedFrames::TopFrame,
                )
            }
        };
        manager.add_script(&UserScript::new(
            &source,
            frames,
            UserScriptInjectionTime::Start,
            &[],
            &[],
        ));
        if let Config::Browser(proxy) = config {
            policy::proxy_auth(&web, proxy, &events);
        }
        policy::install(&web, &events);
        host.add(&web);
        host.realize();
        host.window()
            .context("No GTK window")?
            .reparent(&parent, 0, 0);
        page_input(&host, false);
        let weak = Rc::downgrade(&host);
        let sink = events.clone();
        web.connect_button_press_event(move |_, _| {
            if let Some(host) = weak.upgrade() {
                page_input(&host, true);
                sink.send(Event::PageFocused);
            }
            glib::Propagation::Proceed
        });
        let download_handler = matches!(config, Config::Browser(_))
            .then(|| download::install(&context, &web, &events, pump.clone()));
        events.send(Event::Ready);
        Ok(Self {
            web,
            host,
            events,
            parent,
            _pump: pump,
            download_handler,
        })
    }

    pub fn element(&self, _: &App) -> AnyElement {
        let host = self.host.clone();
        canvas(
            |_, _, _| (),
            move |bounds, _, win, cx| {
                let bounds = bounds.intersect(&win.content_mask().bounds);
                if bounds.is_empty() {
                    host.hide();
                    return;
                }
                let scale = win.scale_factor() / host.scale_factor() as f32;
                let pixel = |v: gpui::Pixels| (f32::from(v) * scale).round() as i32;
                win.use_keyed_state(("webkit", Rc::as_ptr(&host) as usize), cx, |_, _| {
                    Visible(host.clone())
                });
                if let Some(window) = host.window() {
                    let width = pixel(bounds.size.width).max(1);
                    let height = pixel(bounds.size.height).max(1);
                    host.resize(width, height);
                    window.move_resize(pixel(bounds.left()), pixel(bounds.top()), width, height);
                    host.show_all();
                }
            },
        )
        .size_full()
        .into_any_element()
    }
    pub fn focus_host(&self) {
        page_input(&self.host, false);
        self.parent.focus(0);
    }

    pub fn focus(&self, _: &mut Window, _: &mut App) {
        page_input(&self.host, true);
        self.web.grab_focus();
        if let Some(window) = self.host.window() {
            window.focus(0);
        }
    }
    pub fn navigate(&self, url: &Url) {
        self.web.load_uri(url.as_str());
    }
    pub fn perform(&self, action: Action) {
        match action {
            Action::Back => self.web.go_back(),
            Action::Forward => self.web.go_forward(),
            Action::Reload {
                bypass_cache: false,
            } => self.web.reload(),
            Action::Reload { bypass_cache: true } => self.web.reload_bypass_cache(),
            Action::Stop => self.web.stop_loading(),
            Action::Zoom(factor) => self.web.set_zoom_level(factor),
        }
    }
    pub fn script(&self, script: &str) {
        self.web
            .evaluate_javascript(script, None, None, None::<&gtk::gio::Cancellable>, |_| {});
    }
    pub fn find(&self, revision: u64, script: &str) {
        use javascriptcore::ValueExt;
        let events = self.events.clone();
        self.web.evaluate_javascript(
            script,
            Some("CodevisorFind"),
            None,
            None::<&gtk::gio::Cancellable>,
            move |res| {
                if let Ok(result) = res
                    && let Some(json) = result.to_json(0)
                {
                    events.find_result(revision, &json);
                }
            },
        );
    }
}
