mod cookies;
mod download;
mod embedded;
mod keyboard;
mod policy;
mod popup;
mod preview;
mod sandbox;
mod stores;
mod wayland;

use super::{Action, Config, Event, Events, Failure, Frame, Snapshot};
use anyhow::{Context, Result};
use desktop_ui::x11;
use gpui::{AnyElement, App, Task, Window};
use gtk::{glib, prelude::*};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::rc::{Rc, Weak};
pub(crate) use stores::reset;
use url::Url;
use webkit2gtk::{
    UserContentInjectedFrames, UserContentManager, UserContentManagerExt, UserScript,
    UserScriptInjectionTime, WebContext, WebContextExt, WebViewExt, WebsiteDataManagerExt,
};

enum Surface {
    Embedded(Rc<embedded::Embedded>),
    Companion(wayland::Companion),
}

pub struct WebView {
    page: Page,
    surface: Surface,
}

struct Page {
    web: webkit2gtk::WebView,
    events: Events,
    download_handler: Option<glib::SignalHandlerId>,
}

struct Visible(Rc<gtk::Window>, Weak<gpui::AnyWindowHandle>);

pub(crate) fn inline_previews() -> bool {
    if !sandbox::available() {
        return false;
    }
    if gtk::is_initialized() {
        return gtk::is_initialized_main_thread()
            && gtk::gdk::Display::default().is_some_and(|display| {
                !display.is_closed() && display.type_().name().contains("X11")
            });
    }
    let gpui::WindowingRequest::Windowed(environment) = x11::windowing() else {
        return false;
    };
    environment.guess_compositor() == "X11"
}

fn attached(attachment: &Weak<gpui::AnyWindowHandle>, window: &Window) -> bool {
    attachment
        .upgrade()
        .is_some_and(|owner| *owner == Window::window_handle(window))
}

impl Drop for Visible {
    fn drop(&mut self) {
        if self.1.upgrade().is_some() {
            self.0.hide();
        }
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        if let Some(scope) = &self.events.popup {
            scope.close();
        }
        if let Some(handler) = self.download_handler.take()
            && let Some(context) = self.web.context()
        {
            context.disconnect(handler);
        }
        self.web.stop_loading();
        if let Some(host) = self.web.parent().and_downcast::<gtk::Container>() {
            host.remove(&self.web);
        }
        unsafe { self.web.destroy() }
    }
}

impl WebView {
    pub fn new(config: &Config, events: Events, window: &mut Window, cx: &mut App) -> Result<Self> {
        anyhow::ensure!(
            events.preview == config.preview(),
            "Mismatched WebKit preview configuration"
        );
        if events.is_preview() {
            anyhow::ensure!(
                inline_previews(),
                "Sandboxed inline HTML previews are unavailable"
            );
        }
        let pump = x11::pump(cx)?;
        let context = stores::context(config, cx)?;
        let page = web_view(config, &context, events, None, &pump)?;
        let view = page.attach(window, cx, pump)?;
        view.page.events.send(Event::Ready);
        Ok(view)
    }

    pub fn reparent(&self, window: &mut Window, _: &mut App) -> Result<()> {
        match &self.surface {
            Surface::Embedded(child) => child.attach(window),
            Surface::Companion(companion) => {
                companion.attach(window);
                Ok(())
            }
        }
    }

    pub(crate) fn is_companion(&self) -> bool {
        matches!(self.surface, Surface::Companion(_))
    }

    pub(crate) fn viewport_scale(&self, window: &Window) -> f32 {
        match &self.surface {
            Surface::Embedded(child) => child.viewport_scale(window),
            Surface::Companion(_) => 1.,
        }
    }

    pub(crate) fn companion_viewport(&self, size: Option<crate::viewport::Dimensions>) {
        if let Surface::Companion(companion) = &self.surface {
            companion.resize_viewport(size);
        }
    }

    pub fn element(&self, cx: &App, attachment: Weak<gpui::AnyWindowHandle>) -> AnyElement {
        match &self.surface {
            Surface::Embedded(child) => child.element(attachment),
            Surface::Companion(companion) => companion.element(cx, attachment),
        }
    }

    pub(crate) fn current_press(&self, at: std::time::Instant) -> bool {
        match &self.surface {
            Surface::Embedded(child) => child.current_press(at),
            Surface::Companion(_) => true,
        }
    }

    pub fn focus_host(&self) {
        match &self.surface {
            Surface::Embedded(child) => child.focus_host(),
            Surface::Companion(companion) => companion.focus_host(),
        }
    }

    pub fn focus(&self, _: &mut Window, _: &mut App) {
        match &self.surface {
            Surface::Embedded(child) => child.focus(&self.page.web, 0),
            Surface::Companion(companion) => {
                companion.focus();
                self.page.web.grab_focus();
            }
        }
    }

    pub fn navigate(&self, url: &Url) {
        if self.page.events.is_preview() {
            return;
        }
        self.page.web.load_uri(url.as_str());
    }

    pub fn load_preview(&self, document: &str) -> Result<()> {
        anyhow::ensure!(
            self.page.events.accepts_document(document),
            "Invalid preview document"
        );
        anyhow::ensure!(!document.contains('\0'), "Invalid HTML preview document");
        self.page.web.load_html(document, None);
        Ok(())
    }

    pub fn perform(&self, action: Action) {
        if self.page.events.is_preview() {
            return;
        }
        let web = &self.page.web;
        match action {
            Action::Back => web.go_back(),
            Action::Forward => web.go_forward(),
            Action::Reload {
                bypass_cache: false,
            } => web.reload(),
            Action::Reload { bypass_cache: true } => web.reload_bypass_cache(),
            Action::Stop => web.stop_loading(),
            Action::Zoom(factor) => web.set_zoom_level(factor),
            Action::DeveloperTools => {
                if let Some(inspector) = web.inspector() {
                    webkit2gtk::WebInspectorExt::show(&inspector);
                }
            }
        }
    }

    pub fn script(&self, script: &str) {
        if self.page.events.is_preview() {
            return;
        }
        self.page.web.evaluate_javascript(
            script,
            None,
            None,
            None::<&gtk::gio::Cancellable>,
            |_| {},
        );
    }

    pub fn evaluate(&self, query: super::Query, revision: u64, script: &str) {
        use javascriptcore::ValueExt;
        if self.page.events.is_preview() {
            return;
        }
        let events = self.page.events.clone();
        self.page.web.evaluate_javascript(
            script,
            Some("CodevisorFind"),
            None,
            None::<&gtk::gio::Cancellable>,
            move |res| {
                if let Ok(result) = res
                    && let Some(json) = result.to_json(0)
                {
                    events.evaluated(query, revision, &json);
                }
            },
        );
    }
}

fn web_view(
    config: &Config,
    context: &WebContext,
    events: Events,
    popup: Option<(&webkit2gtk::WebView, popup::Navigation)>,
    pump: &Rc<Task<()>>,
) -> Result<Page> {
    let manager = UserContentManager::new();
    let builder = webkit2gtk::WebView::builder().user_content_manager(&manager);
    let (builder, initial) = match popup {
        Some(_) if events.is_preview() => anyhow::bail!("HTML previews cannot open popups"),
        Some((parent, navigation)) => (builder.related_view(parent), Some(navigation)),
        None => (builder.web_context(context), None),
    };
    let web = if events.is_preview() {
        preview::build(builder, context, events.is_model())?
    } else {
        builder.build()
    };
    let private = !matches!(config, Config::Browser(_));
    let storage = web
        .website_data_manager()
        .context("Missing WebKit storage")?;
    anyhow::ensure!(
        web.context().as_ref() == Some(context)
            && web.is_ephemeral() == private
            && storage.is_ephemeral() == private
            && context.website_data_manager().as_ref() == Some(&storage),
        "Unexpected WebKit storage"
    );
    install_script(&web, &manager, config, &events)?;
    policy::install(&web, &events, initial);
    let download_handler = if let Config::Browser(proxy) = config {
        if let Some(settings) = WebViewExt::settings(&web) {
            webkit2gtk::SettingsExt::set_enable_html5_local_storage(&settings, true);
            webkit2gtk::SettingsExt::set_enable_developer_extras(&settings, true);
        }
        policy::proxy_auth(&web, proxy, &events);
        popup::install(&web, &events, pump.clone());
        Some(download::install(context, &web, &events, pump.clone()))
    } else {
        None
    };
    Ok(Page {
        web,
        events,
        download_handler,
    })
}

fn install_script(
    web: &webkit2gtk::WebView,
    manager: &UserContentManager,
    config: &Config,
    events: &Events,
) -> Result<()> {
    let (source, frames) = match config {
        Config::Preview(_) => return Ok(()),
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
            let proof = format!("{}:", uuid::Uuid::new_v4().simple());
            let script = launch.install_script(pane_id, *dark, &channel, &proof);
            let sink = events.clone();
            let weak = web.downgrade();
            manager.connect_script_message_received(Some(&channel), move |_, res| {
                if let Some(view) = weak.upgrade()
                    && let Some(source) = view.uri()
                    && let Some(value) = res.js_value()
                    && let Some(json) = value.to_string().strip_prefix(proof.as_str())
                {
                    sink.message(&source, json);
                }
            });
            anyhow::ensure!(
                manager.register_script_message_handler(&channel),
                "Could not install plugin bridge"
            );
            (script, UserContentInjectedFrames::TopFrame)
        }
    };
    manager.add_script(&UserScript::new(
        &source,
        frames,
        UserScriptInjectionTime::Start,
        &[],
        &[],
    ));
    Ok(())
}

impl Page {
    fn attach(self, window: &Window, cx: &mut App, pump: Rc<Task<()>>) -> Result<WebView> {
        let handle = HasWindowHandle::window_handle(window)
            .map_err(|_| anyhow::anyhow!("Missing window handle"))?;
        anyhow::ensure!(self.web.parent().is_none(), "WebKit view already mounted");
        let surface = match handle.as_raw() {
            RawWindowHandle::Wayland(_) if self.events.is_preview() => {
                anyhow::bail!("HTML previews require X11 embedding")
            }
            RawWindowHandle::Wayland(_) => Surface::Companion(wayland::Companion::new(
                &self.web,
                &self.events,
                window,
                cx,
                pump,
            )),
            RawWindowHandle::Xlib(_) | RawWindowHandle::Xcb(_) => Surface::Embedded(
                embedded::Embedded::new(&self.web, &self.events, window, cx)?,
            ),
            _ => anyhow::bail!("Unsupported WebKit window"),
        };
        Ok(WebView {
            page: self,
            surface,
        })
    }
}
