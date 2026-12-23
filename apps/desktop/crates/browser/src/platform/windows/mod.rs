mod cookies;
mod handlers;

use super::{Action, Config, Event, Events, Failure, Frame, Snapshot};
use ::windows::{
    Win32::Foundation::{E_POINTER, HWND, RECT},
    core::{HSTRING, Interface, PCWSTR, PWSTR, Result as WinResult},
};
use anyhow::{Context, Result};
use gpui::{AnyElement, App, Window, canvas, prelude::*};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use sha2::{Digest, Sha256};
use std::{
    cell::{Cell, OnceCell},
    path::PathBuf,
    rc::{Rc, Weak},
};
use url::Url;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};

pub struct WebView {
    inner: Rc<OnceCell<Browser>>,
    events: Events,
}

struct Browser {
    controller: ICoreWebView2Controller,
    web: ICoreWebView2,
    bounds: Cell<Option<RECT>>,
}

impl Drop for Browser {
    fn drop(&mut self) {
        unsafe {
            let _ = self.controller.Close();
        }
    }
}

struct Visible(Weak<OnceCell<Browser>>);
impl Drop for Visible {
    fn drop(&mut self) {
        if let Some(cell) = self.0.upgrade()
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
    // GPUI calls OleInitialize on this thread. Keep COM objects here and
    // complete both asynchronous creation steps through its message loop.
    pub fn new(config: &Config, events: Events, window: &mut Window, _: &mut App) -> Result<Self> {
        let RawWindowHandle::Win32(handle) = HasWindowHandle::window_handle(window)
            .map_err(|_| anyhow::anyhow!("Missing Win32 handle"))?
            .as_raw()
        else {
            anyhow::bail!("Expected a Win32 window");
        };
        let parent = HWND(handle.hwnd.get() as _);
        let inner = Rc::new(OnceCell::new());
        let weak = Rc::downgrade(&inner);
        let options = CoreWebView2EnvironmentOptions::default();
        let mut folder =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Missing app data folder")?)
                .join("Codevisor Desktop")
                .join("WebView2");
        if let Config::Browser(proxy) = config {
            let origin = proxy.base.origin().ascii_serialization();
            folder.push(
                Sha256::digest(origin.as_bytes())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>(),
            );
            unsafe {
                options.set_additional_browser_arguments(format!(
                    "--proxy-server={origin} --proxy-bypass-list=<-loopback>"
                ));
            }
        } else {
            folder.push("Plugins");
        }
        let options: ICoreWebView2EnvironmentOptions = options.into();
        let config = config.clone();
        let sender = events.clone();
        let callback =
            CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
                if weak.upgrade().is_none() {
                    return Ok(());
                }
                let result = status
                    .and_then(|_| env.ok_or_else(|| ::windows::core::Error::from(E_POINTER)))
                    .and_then(|env| create_controller(env, parent, config, sender.clone(), weak));
                if result.is_err() {
                    sender.send(Event::Failed(Failure::Unavailable));
                }
                Ok(())
            }));
        unsafe {
            CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                &HSTRING::from(folder.as_os_str()),
                &options,
                &callback,
            )?;
        }
        Ok(Self { inner, events })
    }

    pub fn element(&self, _: &App) -> AnyElement {
        let weak = Rc::downgrade(&self.inner);
        canvas(
            |_, _, _| (),
            move |bounds, _, window, cx| {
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
                    Visible(weak.clone())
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
    pub fn navigate(&self, url: &Url) {
        if let Some(b) = self.inner.get()
            && unsafe { b.web.Navigate(&HSTRING::from(url.as_str())) }.is_err()
        {
            self.events.send(Event::Failed(Failure::Network));
        }
    }
    pub fn perform(&self, action: Action) {
        let Some(b) = self.inner.get() else { return };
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
            };
        }
    }
    pub fn script(&self, script: &str) {
        if let Some(b) = self.inner.get() {
            unsafe {
                let _ = b.web.ExecuteScript(&HSTRING::from(script), None);
            }
        }
    }
    pub fn find(&self, revision: u64, script: &str) {
        let Some(b) = self.inner.get() else { return };
        let events = self.events.clone();
        let reply = ExecuteScriptCompletedHandler::create(Box::new(move |status, data| {
            if status.is_ok() {
                events.find_result(revision, &data);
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
    unsafe {
        let options = env.CreateCoreWebView2ControllerOptions()?;
        if matches!(config, Config::Plugin { .. }) {
            options.SetProfileName(&HSTRING::from(uuid::Uuid::new_v4().to_string()))?;
            options.SetIsInPrivateModeEnabled(true)?;
        }
        let callback = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
            move |status, controller| {
                let Some(cell) = weak.upgrade() else {
                    if let Some(c) = controller {
                        let _ = c.Close();
                    }
                    return Ok(());
                };
                let result = status
                    .and_then(|_| controller.ok_or_else(|| ::windows::core::Error::from(E_POINTER)))
                    .and_then(|controller| {
                        controller.SetIsVisible(false)?;
                        let web = controller.CoreWebView2()?;
                        let browser = Browser {
                            controller,
                            web,
                            bounds: Cell::new(None),
                        };
                        handlers::install(&browser, &config, &events)?;
                        let _ = cell.set(browser);
                        Ok(())
                    });
                if result.is_err() {
                    events.send(Event::Failed(Failure::Unavailable));
                }
                Ok(())
            },
        ));
        env.CreateCoreWebView2ControllerWithOptions(parent, &options, &callback)
    }
}

fn string(get: impl FnOnce(*mut PWSTR) -> WinResult<()>) -> WinResult<String> {
    let mut result = PWSTR::null();
    get(&mut result)?;
    Ok(take_pwstr(result))
}
