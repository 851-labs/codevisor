use ::windows::{
    Win32::Foundation::{E_POINTER, HWND, RECT},
    core::{Error, HSTRING, Interface, PCWSTR, PWSTR, Result as WinResult},
};
use anyhow::{Context, Result};
use gpui::{App, Bounds, Pixels, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    cell::{Cell, OnceCell},
    path::PathBuf,
    rc::{Rc, Weak},
};
use url::Url;
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};

#[derive(Default)]
struct State {
    browser: OnceCell<Browser>,
    bounds: Cell<Option<RECT>>,
}

pub(super) struct Child(Rc<State>);

struct Browser {
    controller: ICoreWebView2Controller,
    web: ICoreWebView2,
}

struct Page {
    url: Url,
    directory: Option<PathBuf>,
}

impl Child {
    pub fn new(file: &super::File, window: &mut Window, _: &mut App) -> Result<Self> {
        let local = file.location().context("Missing preview")?;
        let page = if local.path().ends_with(".html") {
            let (url, folder) = file.virtual_page().context("Missing player")?;
            Page {
                url,
                directory: Some(folder),
            }
        } else {
            Page {
                url: local,
                directory: None,
            }
        };
        let RawWindowHandle::Win32(handle) = HasWindowHandle::window_handle(window)
            .map_err(|_| anyhow::anyhow!("Missing Win32 handle"))?
            .as_raw()
        else {
            anyhow::bail!("Expected Win32 window");
        };
        let parent = HWND(handle.hwnd.get() as _);
        let folder =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Missing app data folder")?)
                .join("Codevisor Desktop")
                .join("WebView2")
                .join("Previews");
        let state = Rc::new(State::default());
        let weak = Rc::downgrade(&state);
        let options: ICoreWebView2EnvironmentOptions =
            CoreWebView2EnvironmentOptions::default().into();
        let callback =
            CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |status, env| {
                if status.is_ok()
                    && let Some(env) = env
                    && weak.upgrade().is_some()
                {
                    let _ = connect(env, parent, page, weak);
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
        Ok(Self(state))
    }

    pub fn evaluate(&self, script: &str, response: tokio::sync::oneshot::Sender<String>) {
        let Some(browser) = self.0.browser.get() else {
            return;
        };
        let reply = ExecuteScriptCompletedHandler::create(Box::new(move |status, data| {
            if status.is_ok() {
                let _ = response.send(data);
            }
            Ok(())
        }));
        unsafe {
            let _ = browser.web.ExecuteScript(&HSTRING::from(script), &reply);
        }
    }

    pub fn place(&self, bounds: Bounds<Pixels>, scale: f32) {
        let pixel = |v: Pixels| (f32::from(v) * scale).round() as i32;
        let rect = RECT {
            left: pixel(bounds.left()),
            top: pixel(bounds.top()),
            right: pixel(bounds.right()),
            bottom: pixel(bounds.bottom()),
        };
        if self.0.bounds.replace(Some(rect)) != Some(rect)
            && let Some(browser) = self.0.browser.get()
        {
            browser.show(rect);
        }
    }

    pub fn hide(&self) {
        if self.0.bounds.take().is_some()
            && let Some(browser) = self.0.browser.get()
        {
            unsafe {
                let _ = browser
                    .web
                    .ExecuteScript(&HSTRING::from(super::PAUSE), None);
                let _ = browser.controller.SetIsVisible(false);
            }
        }
    }
}

fn connect(
    env: ICoreWebView2Environment,
    parent: HWND,
    page: Page,
    weak: Weak<State>,
) -> WinResult<()> {
    let env = env.cast::<ICoreWebView2Environment10>()?;
    unsafe {
        let options = env.CreateCoreWebView2ControllerOptions()?;
        options.SetProfileName(&HSTRING::from("Media"))?;
        options.SetIsInPrivateModeEnabled(true)?;
        let callback = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
            move |status, controller| {
                let Some(controller) = controller else {
                    return Ok(());
                };
                let Some(state) = weak.upgrade().filter(|_| status.is_ok()) else {
                    return controller.Close();
                };
                controller.SetIsVisible(false)?;
                let web = controller.CoreWebView2()?;
                let browser = Browser { controller, web };
                if browser.load(page).is_ok() {
                    if let Some(rect) = state.bounds.get() {
                        browser.show(rect);
                    }
                    let _ = state.browser.set(browser);
                }
                Ok(())
            },
        ));
        env.CreateCoreWebView2ControllerWithOptions(parent, &options, &callback)
    }
}

impl Browser {
    fn load(&self, source: Page) -> WinResult<()> {
        let web = &self.web;
        let page = source.url;
        let url = HSTRING::from(page.as_str());
        let mut token = 0;
        unsafe {
            let settings = web.Settings()?;
            settings.SetIsScriptEnabled(source.directory.is_some())?;
            if let Some(directory) = source.directory {
                let host = page.host_str().ok_or_else(|| Error::from(E_POINTER))?;
                web.cast::<ICoreWebView2_3>()?
                    .SetVirtualHostNameToFolderMapping(
                        &HSTRING::from(host),
                        &HSTRING::from(directory.as_os_str()),
                        COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY,
                    )?;
            }
            settings.SetIsWebMessageEnabled(false)?;
            settings.SetAreHostObjectsAllowed(false)?;
            settings.SetAreDefaultContextMenusEnabled(false)?;
            settings.SetAreDevToolsEnabled(false)?;
            settings.SetIsStatusBarEnabled(false)?;
            web.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    let args = args.ok_or_else(|| Error::from(E_POINTER))?;
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    let uri = take_pwstr(uri);
                    args.SetCancel(Url::parse(&uri).as_ref().ok() != Some(&page))
                })),
                &mut token,
            )?;
            web.add_PermissionRequested(
                &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                    args.ok_or_else(|| Error::from(E_POINTER))?
                        .SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)
                })),
                &mut token,
            )?;
            web.add_NewWindowRequested(
                &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                    args.ok_or_else(|| Error::from(E_POINTER))?.SetHandled(true)
                })),
                &mut token,
            )?;
            web.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(|_, args| {
                    args.ok_or_else(|| Error::from(E_POINTER))?.SetCancel(true)
                })),
                &mut token,
            )?;
            web.Navigate(&url)
        }
    }

    fn show(&self, rect: RECT) {
        unsafe {
            let _ = self.controller.SetBounds(rect);
            let _ = self.controller.SetIsVisible(true);
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        unsafe {
            let _ = self.controller.Close();
        }
    }
}
