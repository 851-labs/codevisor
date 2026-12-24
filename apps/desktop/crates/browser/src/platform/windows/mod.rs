mod cookies;
mod download;
mod handlers;
mod links;
mod popup;
mod preview;
mod stores;
pub(crate) use stores::clear_store;

use super::{Action, Config, Event, Events, Failure, Frame, Snapshot, loading::Loading};
use ::windows::{
    Win32::Foundation::{E_POINTER, E_UNEXPECTED, HWND, RECT},
    core::{HSTRING, Interface, PCWSTR, PWSTR, Result as WinResult},
};
use anyhow::{Context, Result};
use gpui::{AnyElement, App, Window, canvas, prelude::*};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    cell::{Cell, OnceCell},
    rc::{Rc, Weak},
};
use url::Url;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};

pub struct WebView {
    inner: Rc<OnceCell<Browser>>,
    events: Events,
}

struct Browser {
    controller: Rc<Controller>,
    web: ICoreWebView2,
    bounds: Cell<Option<RECT>>,
    preview: OnceCell<Rc<preview::Session>>,
}

struct Controller {
    native: ICoreWebView2Controller,
    popups: popup::Popups,
}

impl std::ops::Deref for Controller {
    type Target = ICoreWebView2Controller;

    fn deref(&self) -> &Self::Target {
        &self.native
    }
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.popups.cancel();
        unsafe {
            let _ = self.native.Close();
        }
    }
}

struct Visible(Weak<OnceCell<Browser>>, Weak<gpui::AnyWindowHandle>);
impl Drop for Visible {
    fn drop(&mut self) {
        if self.1.upgrade().is_some()
            && let Some(cell) = self.0.upgrade()
            && let Some(browser) = cell.get()
        {
            browser.bounds.set(None);
            unsafe {
                let _ = browser.controller.SetIsVisible(false);
            }
        }
    }
}

impl WebView {
    fn parent(window: &Window) -> Result<HWND> {
        let RawWindowHandle::Win32(handle) = HasWindowHandle::window_handle(window)
            .map_err(|_| anyhow::anyhow!("Missing Win32 handle"))?
            .as_raw()
        else {
            anyhow::bail!("Expected a Win32 window");
        };
        Ok(HWND(handle.hwnd.get() as _))
    }

    pub fn new(config: &Config, events: Events, window: &mut Window, _: &mut App) -> Result<Self> {
        anyhow::ensure!(
            events.is_preview() == matches!(config, Config::HtmlPreview),
            "Mismatched WebView2 preview configuration"
        );
        let parent = Self::parent(window)?;
        let inner = Rc::new(OnceCell::new());
        let weak = Rc::downgrade(&inner);
        let options = CoreWebView2EnvironmentOptions::default();
        let folder = stores::folder(config)?;
        if events.is_preview() {
            preview::configure(&options);
        } else if let Config::Browser(proxy) = config {
            let origin = proxy.base.origin().ascii_serialization();
            unsafe {
                options.set_additional_browser_arguments(format!(
                    "--proxy-server={origin} --proxy-bypass-list=<-loopback>"
                ));
            }
        }
        let config = config.clone();
        let sender = events.clone();
        stores::environment(folder, options, move |result| {
            if weak.upgrade().is_none() {
                return;
            }
            if result
                .and_then(|env| create_controller(env, parent, config, sender.clone(), weak))
                .is_err()
            {
                sender.send(Event::Failed(Failure::Unavailable));
            }
        })?;
        Ok(Self { inner, events })
    }

    pub fn reparent(&self, window: &mut Window, _: &mut App) -> Result<()> {
        let parent = Self::parent(window)?;
        let browser = self
            .inner
            .get()
            .context("WebView2 controller is starting")?;
        unsafe {
            browser.controller.SetIsVisible(false)?;
            browser.controller.SetParentWindow(parent)?;
            browser.controller.NotifyParentWindowPositionChanged()?;
        }
        browser.bounds.set(None);
        Ok(())
    }

    pub fn element(&self, _: &App, attachment: Weak<gpui::AnyWindowHandle>) -> AnyElement {
        let weak = Rc::downgrade(&self.inner);
        canvas(
            |_, _, _| (),
            move |bounds, _, window, cx| {
                let Some(attached) = attachment.upgrade() else {
                    return;
                };
                if *attached != Window::window_handle(window) {
                    return;
                }
                let Some(inner) = weak.upgrade() else { return };
                let Some(browser) = inner.get() else { return };
                let bounds = bounds.intersect(&window.content_mask().bounds);
                let scale = window.scale_factor();
                let px = |x: gpui::Pixels| (f32::from(x) * scale).round() as i32;
                let rect = RECT {
                    left: px(bounds.left()),
                    top: px(bounds.top()),
                    right: px(bounds.right()),
                    bottom: px(bounds.bottom()),
                };
                window.use_keyed_state(("webview2", Rc::as_ptr(&inner) as usize), cx, |_, _| {
                    Visible(weak.clone(), attachment.clone())
                });
                if browser.bounds.replace(Some(rect)) != Some(rect) {
                    unsafe {
                        let _ = browser.controller.SetBounds(rect);
                        let _ = browser.controller.SetIsVisible(!bounds.is_empty());
                    }
                }
            },
        )
        .size_full()
        .into_any_element()
    }

    pub fn focus_host(&self) {
        if let Some(browser) = self.inner.get() {
            let mut parent = HWND::default();
            unsafe {
                if browser.controller.ParentWindow(&mut parent).is_ok() {
                    let _ = ::windows::Win32::UI::Input::KeyboardAndMouse::SetFocus(Some(parent));
                }
            }
        }
    }

    pub fn focus(&self, _: &mut Window, _: &mut App) {
        if let Some(b) = self.inner.get() {
            unsafe {
                let _ = b
                    .controller
                    .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
        }
    }

    fn browsing(&self) -> Option<&Browser> {
        self.inner.get().filter(|_| !self.events.is_preview())
    }

    pub fn navigate(&self, url: &Url) {
        if let Some(b) = self.browsing()
            && unsafe { b.web.Navigate(&HSTRING::from(url.as_str())) }.is_err()
        {
            self.events.send(Event::Failed(Failure::Network));
        }
    }
    pub fn perform(&self, action: Action) {
        let Some(b) = self.browsing() else { return };
        unsafe {
            let _ = match action {
                Action::Back => b.web.GoBack(),
                Action::Forward => b.web.GoForward(),
                Action::Stop => b.web.Stop(),
                Action::Reload {
                    bypass_cache: false,
                } => b.web.Reload(),
                Action::Reload { bypass_cache: true } => b.web.CallDevToolsProtocolMethod(
                    ::windows::core::w!("Page.reload"),
                    ::windows::core::w!("{\"ignoreCache\":true}"),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
                ),
                Action::Zoom(factor) => b.controller.SetZoomFactor(factor),
                Action::DeveloperTools => b.web.OpenDevToolsWindow(),
            };
        }
    }
    pub fn script(&self, script: &str) {
        if let Some(b) = self.browsing() {
            unsafe {
                let _ = b.web.ExecuteScript(&HSTRING::from(script), None);
            }
        }
    }
    pub fn evaluate(&self, query: super::Query, revision: u64, script: &str) {
        let Some(b) = self.browsing() else { return };
        let events = self.events.clone();
        let reply = ExecuteScriptCompletedHandler::create(Box::new(move |status, data| {
            if status.is_ok() {
                events.evaluated(query, revision, &data);
            }
            Ok(())
        }));
        unsafe {
            let _ = b.web.ExecuteScript(&HSTRING::from(script), &reply);
        }
    }
}

fn create_controller(
    env: ICoreWebView2Environment,
    parent: HWND,
    config: Config,
    events: Events,
    weak: Weak<OnceCell<Browser>>,
) -> WinResult<()> {
    let env = env.cast::<ICoreWebView2Environment10>()?;
    let options = unsafe { env.CreateCoreWebView2ControllerOptions()? };
    if matches!(config, Config::Plugin { .. } | Config::HtmlPreview) {
        unsafe {
            options.SetProfileName(&HSTRING::from(uuid::Uuid::new_v4().to_string()))?;
            options.SetIsInPrivateModeEnabled(true)?;
        }
    }
    Browser::create(&env, parent, &options, move |result| {
        let Some(cell) = weak.upgrade() else { return };
        let result = result.and_then(|browser| {
            handlers::install(&browser, &config, &events)?;
            cell.set(browser)
                .map_err(|_| ::windows::core::Error::from(E_UNEXPECTED))?;
            if let Some(browser) = cell.get()
                && let Some(preview) = browser.preview.get()
            {
                preview.start(&browser.web)?;
            }
            Ok(())
        });
        if result.is_err() {
            events.send(Event::Failed(Failure::Unavailable));
        } else if matches!(config, Config::Browser(_)) {
            events.send(Event::Ready);
        }
    })
}

impl Browser {
    fn create(
        env: &ICoreWebView2Environment10,
        parent: HWND,
        options: &ICoreWebView2ControllerOptions,
        ready: impl FnOnce(WinResult<Self>) + 'static,
    ) -> WinResult<()> {
        let callback = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
            move |status, controller| {
                ready(Self::hidden(status, controller));
                Ok(())
            },
        ));
        unsafe { env.CreateCoreWebView2ControllerWithOptions(parent, options, &callback) }
    }

    fn hidden(
        status: WinResult<()>,
        controller: Option<ICoreWebView2Controller>,
    ) -> WinResult<Self> {
        let controller = controller.map(|native| Controller {
            native,
            popups: popup::Popups::default(),
        });
        status?;
        let controller = controller.ok_or_else(|| ::windows::core::Error::from(E_POINTER))?;
        unsafe { controller.SetIsVisible(false)? };
        let web = unsafe { controller.CoreWebView2()? };
        Ok(Self {
            controller: Rc::new(controller),
            web,
            bounds: Cell::new(None),
            preview: OnceCell::new(),
        })
    }
}

fn string(get: impl FnOnce(*mut PWSTR) -> WinResult<()>) -> WinResult<String> {
    let mut result = PWSTR::null();
    get(&mut result)?;
    Ok(take_pwstr(result))
}
