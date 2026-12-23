mod download;
use super::{Action, Config, Event, Events, Failure, Frame, Snapshot};
use crate::{
    commands,
    cookies::{Change, Cookie},
};
use anyhow::{Context as _, Result};
pub(crate) use download::finished;
use futures::channel::oneshot;
use gpui::{AnyElement, App, Focusable, IntoElement, NativeView, Window};
use gpui_component::ActiveTheme;
use serde_json::json;
use std::{
    ffi::{CStr, CString, c_char, c_void},
    ptr::{self, NonNull},
};
use url::Url;

pub struct WebView {
    native: NativeView,
    owner: Owner,
}

struct Owner {
    handle: NonNull<c_void>,
    // WebKit borrows this stable address only until cvb_destroy detaches its delegates.
    _events: Box<Events>,
}

impl Drop for Owner {
    fn drop(&mut self) {
        // SAFETY: The +1 reference returned by cvb_create is consumed exactly once.
        unsafe { cvb_destroy(self.handle.as_ptr()) };
    }
}

impl WebView {
    pub fn new(config: &Config, events: Events, window: &mut Window, cx: &mut App) -> Result<Self> {
        let (proxy, script) = match config {
            Config::Browser(proxy) => {
                let endpoint = &proxy.base;
                let config = json!({
                    "profile": proxy.profile,
                    "host": endpoint.host_str().context("Missing machine host")?.trim_matches(['[', ']']),
                    "port": endpoint.port_or_known_default().context("Missing machine port")?.to_string(),
                    "tls": endpoint.scheme() == "https",
                    "username": proxy.username,
                    "password": proxy.password,
                });
                (
                    Some(CString::new(config.to_string())?),
                    include_str!("../routing.js").to_owned(),
                )
            }
            Config::Plugin {
                launch,
                pane_id,
                dark,
            } => (None, launch.install_script(pane_id, *dark, "codevisorApp")),
        };
        let script = CString::new(script)?;
        let events = Box::new(events);
        // SAFETY: Creation is on GPUI's main thread. The configuration strings
        // are copied synchronously. Owner keeps the callback context alive.
        let handle = unsafe {
            cvb_create(
                ptr::from_ref(&*events).cast(),
                proxy.as_ref().map_or(ptr::null(), |p| p.as_ptr()),
                script.as_ptr(),
            )
        };
        let owner = Owner {
            handle: NonNull::new(handle)
                .context("WebKit requires macOS 14 for per-profile proxy routing")?,
            _events: events,
        };
        // SAFETY: The newly allocated WKWebView is retained by the owner and
        // is not attached to a hierarchy. GPUI exclusively manages its frame.
        let native = unsafe {
            let view =
                NonNull::new(cvb_view(handle)).context("WebKit could not create a browser")?;
            NativeView::new(view, window, cx)?
        };
        native.set_background(cx.theme().background, cx);
        if matches!(config, Config::Browser(_)) {
            commands::reserve(&native);
        }
        owner._events.send(Event::Ready);
        Ok(Self { native, owner })
    }

    fn handle(&self) -> *mut c_void {
        self.owner.handle.as_ptr()
    }

    pub fn element(&self, _: &App) -> AnyElement {
        self.native.clone().into_any_element()
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        window.focus(&self.native.focus_handle(cx), cx);
    }

    pub fn navigate(&self, url: &Url) {
        if let Ok(url) = CString::new(url.as_str()) {
            // SAFETY: The native owner and string are live for the call.
            unsafe { cvb_load(self.handle(), url.as_ptr()) };
        }
    }

    pub fn perform(&self, action: Action) {
        let (command, factor) = match action {
            Action::Back => (0, 0.0),
            Action::Forward => (1, 0.0),
            Action::Reload {
                bypass_cache: false,
            } => (2, 0.0),
            Action::Reload { bypass_cache: true } => (3, 0.0),
            Action::Stop => (4, 0.0),
            Action::Zoom(factor) => (5, factor),
        };
        // SAFETY: Only the live owner is used, on the GPUI thread.
        unsafe { cvb_action(self.handle(), command, factor) };
    }

    pub fn script(&self, script: &str) {
        if let Ok(script) = CString::new(script) {
            // SAFETY: The script is copied before scheduling evaluation.
            unsafe { cvb_script(self.handle(), script.as_ptr()) };
        }
    }

    pub fn find(&self, revision: u64, script: &str) {
        if let Ok(script) = CString::new(script) {
            // SAFETY: The completion block refers to the native owner weakly.
            unsafe { cvb_find(self.handle(), revision, script.as_ptr()) };
        }
    }

    pub async fn read_cookies(&self) -> Result<Vec<Cookie>> {
        let (tx, rx) = oneshot::channel::<String>();
        // SAFETY: The completion callback consumes the independently owned
        // sender even if the surrounding task is cancelled before it runs.
        unsafe { cvb_read_cookies(self.handle(), Box::into_raw(Box::new(tx)).cast(), reply) };
        let data = rx.await?;
        desktop_core::background(async move { Ok(serde_json::from_str(&data)?) }).await
    }

    pub async fn apply_cookies(&self, changes: Vec<Change>) -> Result<()> {
        let data =
            desktop_core::background(
                async move { Ok(CString::new(serde_json::to_vec(&changes)?)?) },
            )
            .await?;
        let (tx, rx) = oneshot::channel::<String>();
        // SAFETY: The payload is copied synchronously and reply owns tx.
        unsafe {
            cvb_apply_cookies(
                self.handle(),
                data.as_ptr(),
                Box::into_raw(Box::new(tx)).cast(),
                reply,
            )
        };
        anyhow::ensure!(rx.await? == "true", "Cookie update failed");
        Ok(())
    }
}

unsafe extern "C" fn reply(context: *mut c_void, json: *const c_char) {
    // SAFETY: Each cookie operation provides a unique Box and calls reply once.
    let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<String>>()) };
    let _ = sender.send(unsafe { string(json) });
}

unsafe fn string(value: *const c_char) -> String {
    if value.is_null() {
        return String::new();
    }
    // SAFETY: WebKit supplies NSString.UTF8String valid for the callback.
    unsafe { CStr::from_ptr(value) }
        .to_string_lossy()
        .into_owned()
}

// All delegate entry points borrow the context only on the main thread.
// The native owner clears its pointer before releasing the boxed Events.
#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_allow(events: &Events, url: *const c_char, frame: u32) -> bool {
    let frame = match frame {
        0 => Frame::Main,
        1 => Frame::Child,
        2 => Frame::Popup,
        3 => Frame::Response,
        _ => return false,
    };
    events.allow(&unsafe { string(url) }, frame)
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_state(
    events: &Events,
    url: *const c_char,
    title: *const c_char,
    loading: bool,
    back: bool,
    forward: bool,
) {
    events.state(Snapshot {
        url: unsafe { string(url) },
        title: unsafe { string(title) },
        loading,
        back,
        forward,
    });
}

#[unsafe(no_mangle)]
extern "C" fn cvb_error(events: &Events, code: i32) {
    #[cfg(debug_assertions)]
    if std::env::var("CODEVISOR_DESKTOP_PROXY_TRACE").as_deref() == Ok("1") {
        eprintln!("WebKit navigation failure {code}");
    }
    let failure = match code {
        -2 => Failure::Terminated,
        -1001 => Failure::Timeout,
        -1003 | -1006 => Failure::Dns,
        -1004 => Failure::Refused,
        -1007 => Failure::Redirects,
        -1009 => Failure::Offline,
        -1206..=-1200 => Failure::Certificate,
        401 => Failure::Unauthorized,
        400..=599 => Failure::Http(code as u16),
        _ => Failure::Network,
    };
    events.send(Event::Failed(failure));
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_message(events: &Events, url: *const c_char, json: *const c_char) {
    events.message(&unsafe { string(url) }, &unsafe { string(json) });
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_found(events: &Events, revision: u64, json: *const c_char) {
    events.find_result(revision, &unsafe { string(json) });
}

type Reply = unsafe extern "C" fn(*mut c_void, *const c_char);

unsafe extern "C" {
    fn cvb_create(
        context: *const c_void,
        proxy: *const c_char,
        script: *const c_char,
    ) -> *mut c_void;
    fn cvb_view(handle: *mut c_void) -> *mut c_void;
    fn cvb_destroy(handle: *mut c_void);
    fn cvb_load(handle: *mut c_void, url: *const c_char);
    fn cvb_action(handle: *mut c_void, command: i32, factor: f64);
    fn cvb_script(handle: *mut c_void, script: *const c_char);
    fn cvb_find(handle: *mut c_void, revision: u64, script: *const c_char);
    fn cvb_read_cookies(handle: *mut c_void, context: *mut c_void, callback: Reply);
    fn cvb_apply_cookies(
        handle: *mut c_void,
        data: *const c_char,
        context: *mut c_void,
        callback: Reply,
    );
}
