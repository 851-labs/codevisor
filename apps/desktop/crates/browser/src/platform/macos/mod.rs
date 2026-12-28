mod download;
mod navigation;
use super::links::LINK_MENU;
use super::{Action, Config, Event, Events, Failure, Snapshot};
use crate::{
    commands,
    cookies::{Change, Cookie},
};
use anyhow::{Context as _, Result};
pub(crate) use download::finished;
use futures::channel::oneshot;
use gpui::{AnyElement, App, Focusable, NativeView, WeakFocusHandle, Window};
use gpui_component::ActiveTheme;
use serde_json::json;
use std::{
    cell::RefCell,
    ffi::{CStr, CString, c_char, c_void},
    ptr::{self, NonNull},
    rc::Rc,
};
use url::Url;

pub struct WebView {
    native: desktop_ui::EmbeddedView,
    owner: Owner,
}

struct Owner {
    handle: NonNull<c_void>,
    events: Rc<Events>,
    page_focus: RefCell<Option<WeakFocusHandle>>,
}

impl Owner {
    fn new(events: Events, create: impl FnOnce(*const c_void) -> *mut c_void) -> Option<Self> {
        let events = Rc::new(events);
        let handle = NonNull::new(create(Rc::as_ptr(&events).cast()))?;
        Some(Self {
            handle,
            events,
            page_focus: RefCell::default(),
        })
    }

    fn attach(&self, window: &mut Window, cx: &mut App) -> Result<NativeView> {
        let native = unsafe {
            let view = NonNull::new(cvb_view(self.handle.as_ptr()))
                .context("Missing detached WebKit view")?;
            NativeView::new(view, window, cx)?
        };
        native.set_background(cx.theme().background, cx);
        if !self.events.is_preview() && self.events.plugin.is_none() {
            commands::reserve(&native);
            self.page_focus
                .replace(Some(native.focus_handle(cx).downgrade()));
        }
        Ok(native)
    }
}

impl Drop for Owner {
    fn drop(&mut self) {
        if let Some(scope) = &self.events.popup {
            scope.close();
        }
        unsafe { cvb_destroy(self.handle.as_ptr()) };
    }
}

impl WebView {
    pub fn new(config: &Config, events: Events, window: &mut Window, cx: &mut App) -> Result<Self> {
        anyhow::ensure!(
            events.preview == config.preview(),
            "Mismatched WebKit preview configuration"
        );
        let (proxy, script) = match config {
            Config::Preview(_) => {
                let model = events.is_model();
                let owner = Owner::new(events, |context| unsafe {
                    cvb_create_preview(context, model)
                })
                .context("Could not create WebKit preview")?;
                let view = Self::mount(owner, window, cx)?;
                unsafe { cvb_prepare_preview(view.owner.handle.as_ptr()) };
                return Ok(view);
            }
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
            } => (
                None,
                launch.install_script(pane_id, *dark, "codevisorApp", ""),
            ),
        };
        let script = CString::new(script)?;
        let owner = Owner::new(events, |context| unsafe {
            cvb_create(
                context,
                proxy.as_ref().map_or(ptr::null(), |p| p.as_ptr()),
                script.as_ptr(),
            )
        })
        .context("WebKit requires macOS 14 for per-profile proxy routing")?;
        if matches!(config, Config::Browser(_)) {
            let links = CString::new(include_str!("links.js"))?;
            let labels = CString::new(serde_json::to_string(&LINK_MENU.map(|(label, _)| label))?)?;
            unsafe { cvb_links(owner.handle.as_ptr(), links.as_ptr(), labels.as_ptr()) };
        }
        let view = Self::mount(owner, window, cx)?;
        view.owner.events.send(Event::Ready);
        Ok(view)
    }

    fn mount(owner: Owner, window: &mut Window, cx: &mut App) -> Result<Self> {
        let native = owner.attach(window, cx)?;
        Ok(Self {
            native: desktop_ui::EmbeddedView::new(native, window, cx),
            owner,
        })
    }

    fn browsing_handle(&self) -> Option<*mut c_void> {
        (!self.owner.events.is_preview()).then_some(self.owner.handle.as_ptr())
    }

    pub fn reparent(&self, window: &mut Window, cx: &mut App) -> Result<()> {
        self.native.detach();
        self.native.attach(self.owner.attach(window, cx)?, window);
        Ok(())
    }

    pub fn element(&self, _: &App, _: std::rc::Weak<gpui::AnyWindowHandle>) -> AnyElement {
        self.native.element()
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        self.native.focus(window, cx);
    }

    pub fn page_is_focused(&self, window: &Window) -> bool {
        self.owner
            .page_focus
            .borrow()
            .as_ref()
            .and_then(WeakFocusHandle::upgrade)
            .is_some_and(|focus| focus.is_focused(window))
    }

    pub(crate) fn cover_html(&self, covered: bool) {
        if self.owner.events.preview == Some(super::Preview::Html) {
            unsafe { cvb_cover_html(self.owner.handle.as_ptr(), covered) };
        }
    }

    pub fn load_preview(&self, document: &str) -> Result<()> {
        anyhow::ensure!(
            self.owner.events.accepts_document(document),
            "Invalid preview document"
        );
        let loaded = unsafe {
            cvb_load_preview(
                self.owner.handle.as_ptr(),
                document.as_ptr(),
                document.len(),
            )
        };
        anyhow::ensure!(loaded, "Could not load WebKit preview");
        Ok(())
    }

    pub(crate) fn preview_query(
        &self,
        query: super::PreviewQuery<'_>,
        sender: oneshot::Sender<String>,
    ) {
        if let Some(script) = query.script(&self.owner.events) {
            unsafe {
                cvb_preview_query(
                    self.owner.handle.as_ptr(),
                    self.owner.events.is_model(),
                    script.as_ptr(),
                    script.len(),
                    Box::into_raw(Box::new(sender)).cast(),
                    reply,
                )
            };
        }
    }

    pub fn navigate(&self, url: &Url) {
        if let Some(handle) = self.browsing_handle()
            && let Ok(url) = CString::new(url.as_str())
        {
            unsafe { cvb_load(handle, url.as_ptr()) };
        }
    }

    pub fn perform(&self, action: Action) {
        let Some(handle) = self.browsing_handle() else {
            return;
        };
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
        unsafe { cvb_action(handle, command, factor) };
    }

    pub fn script(&self, script: &str) {
        if let Some(handle) = self.browsing_handle()
            && let Ok(script) = CString::new(script)
        {
            unsafe { cvb_script(handle, script.as_ptr()) };
        }
    }

    pub fn evaluate(&self, query: super::Query, revision: u64, script: &str) {
        if let Some(handle) = self.browsing_handle()
            && let Ok(script) = CString::new(script)
        {
            unsafe { cvb_evaluate(handle, query as u8, revision, script.as_ptr()) };
        }
    }

    pub async fn read_cookies(&self) -> Result<Vec<Cookie>> {
        let handle = self
            .browsing_handle()
            .context("HTML previews cannot read cookies")?;
        let (tx, rx) = oneshot::channel::<String>();
        unsafe { cvb_read_cookies(handle, Box::into_raw(Box::new(tx)).cast(), reply) };
        let data = rx.await?;
        desktop_core::background(async move { Ok(serde_json::from_str(&data)?) }).await
    }

    pub async fn apply_cookies(&self, changes: Vec<Change>) -> Result<()> {
        let handle = self
            .browsing_handle()
            .context("HTML previews cannot set cookies")?;
        let data =
            desktop_core::background(
                async move { Ok(CString::new(serde_json::to_vec(&changes)?)?) },
            )
            .await?;
        let (tx, rx) = oneshot::channel::<String>();
        unsafe {
            cvb_apply_cookies(
                handle,
                data.as_ptr(),
                Box::into_raw(Box::new(tx)).cast(),
                reply,
            )
        };
        anyhow::ensure!(rx.await? == "true", "Cookie update failed");
        Ok(())
    }
}

pub(crate) async fn clear_store(key: &str) -> std::io::Result<()> {
    let key = CString::new(key)?;
    let (tx, rx) = oneshot::channel::<String>();
    unsafe { cvb_clear_store(key.as_ptr(), Box::into_raw(Box::new(tx)).cast(), reply) };
    match rx.await {
        Ok(status) if status == "true" => Ok(()),
        _ => Err(std::io::Error::other(
            "Could not remove WebKit browser data",
        )),
    }
}

unsafe extern "C" fn reply(context: *mut c_void, json: *const c_char) {
    let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<String>>()) };
    let _ = sender.send(unsafe { string(json) });
}

unsafe fn string(value: *const c_char) -> String {
    if value.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(value) }
        .to_string_lossy()
        .into_owned()
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_link(
    events: &Events,
    url: *const c_char,
    index: i32,
    shift: bool,
) -> bool {
    let Some(link) = events.link(&unsafe { string(url) }) else {
        return false;
    };
    if let Some((_, action)) = LINK_MENU.get(index as usize) {
        events.link_action(&link, *action, shift);
    } else if index == LINK_MENU.len() as i32 {
        events.send(Event::Route(crate::BrowserRoute::DeveloperTools));
    }
    true
}

#[unsafe(no_mangle)]
extern "C" fn cvb_page_pressed(events: &Events) {
    events.page_pressed();
}

#[unsafe(no_mangle)]
extern "C" fn cvb_page_closed(events: &Events) {
    events.closed_by_page();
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
extern "C" fn cvb_preview_ready(events: &Events) {
    events.send(Event::Ready);
}

#[unsafe(no_mangle)]
extern "C" fn cvb_preview_loaded(events: &Events) {
    events.preview_loaded();
}

#[unsafe(no_mangle)]
extern "C" fn cvb_error(events: &Events, code: i32) {
    events.send(Event::Failed(web_failure(events, code)));
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_load_error(events: &Events, code: i32, url: *const c_char) {
    events.failed_load(web_failure(events, code), &unsafe { string(url) });
}

fn web_failure(events: &Events, code: i32) -> Failure {
    #[cfg(debug_assertions)]
    if std::env::var("CODEVISOR_DESKTOP_PROXY_TRACE").as_deref() == Ok("1") {
        eprintln!("WebKit navigation failure {code}");
    }
    match code {
        -2 => Failure::Terminated,
        -1 if events.is_preview() => Failure::Unavailable,
        -1001 => Failure::Timeout,
        -1003 | -1006 => Failure::Dns,
        -1004 => Failure::Refused,
        -1005 => Failure::Interrupted,
        -1007 => Failure::Redirects,
        -1009 => Failure::Offline,
        -1206..=-1201 => Failure::Certificate,
        -1200 => Failure::Insecure,
        401 => Failure::Unauthorized,
        400..=599 => Failure::Http(code as u16),
        _ => Failure::Network,
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_message(events: &Events, url: *const c_char, json: *const c_char) {
    events.message(&unsafe { string(url) }, &unsafe { string(json) });
}

#[unsafe(no_mangle)]
unsafe extern "C" fn cvb_evaluated(events: &Events, query: u8, revision: u64, json: *const c_char) {
    let query = match query {
        0 => super::Query::Find,
        1 => super::Query::Document,
        2 => super::Query::Activity,
        3 => super::Query::Discardable,
        _ => return,
    };
    events.evaluated(query, revision, &unsafe { string(json) });
}

type Reply = unsafe extern "C" fn(*mut c_void, *const c_char);

unsafe extern "C" {
    fn cvb_create(
        context: *const c_void,
        proxy: *const c_char,
        script: *const c_char,
    ) -> *mut c_void;
    fn cvb_create_preview(context: *const c_void, model: bool) -> *mut c_void;
    fn cvb_preview_query(
        handle: *mut c_void,
        model: bool,
        script: *const u8,
        length: usize,
        context: *mut c_void,
        callback: Reply,
    );
    fn cvb_prepare_preview(handle: *mut c_void);
    fn cvb_cover_html(handle: *mut c_void, covered: bool);
    fn cvb_load_preview(handle: *mut c_void, document: *const u8, length: usize) -> bool;
    fn cvb_view(handle: *mut c_void) -> *mut c_void;
    fn cvb_destroy(handle: *mut c_void);
    fn cvb_links(handle: *mut c_void, script: *const c_char, labels: *const c_char);
    fn cvb_load(handle: *mut c_void, url: *const c_char);
    fn cvb_action(handle: *mut c_void, command: i32, factor: f64);
    fn cvb_script(handle: *mut c_void, script: *const c_char);
    fn cvb_evaluate(handle: *mut c_void, query: u8, revision: u64, script: *const c_char);
    fn cvb_clear_store(key: *const c_char, context: *mut c_void, callback: Reply);
    fn cvb_read_cookies(handle: *mut c_void, context: *mut c_void, callback: Reply);
    fn cvb_apply_cookies(
        handle: *mut c_void,
        data: *const c_char,
        context: *mut c_void,
        callback: Reply,
    );
}
