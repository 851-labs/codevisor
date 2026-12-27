mod activation;
mod address;
mod commands;
pub use commands::Command as BrowserCommand;
mod cookies;
mod document;
mod downloads;
mod driver;
mod error;
mod favicon;
pub use favicon::TabIcons;
mod find;
mod history;
mod html;
mod model;
pub use history::{BrowserProfile, TabLabels};
pub use html::HtmlPreview;
pub use model::ModelPreview;
mod links;
pub use links::BrowserLink;
mod location;
mod navigation;
mod opening;
mod pip;
mod platform;
mod plugin;
mod popup;
pub use popup::BrowserPopup;
mod preview;
use desktop_core::web_address::privacy;
mod retention;
mod routes;
mod suggestions;
mod toolbar;
pub use toolbar::FloatingControls;
mod view;
mod viewport;
mod visibility;

use cookies::Profile;
use desktop_core::Client;
use find::Find;
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, Subscription, Task, Window,
};
use gpui_component::{ActiveTheme, Theme, input::InputState};
use navigation::{Page, Proxy};
use opening::Start;
use platform::WebView;
use plugin::Plugin;
pub use plugin::{
    PluginAppResource, PluginDisplay, PluginDisplayMode, PluginSettings, valid_plugin_pane,
};
pub use preview::{BrowserPreview, BrowserPreviewEvent, PreviewTool};
pub use routes::{BrowserLinkDestination, BrowserRoute};
use std::rc::Rc;
use suggestions::Suggestions;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BrowserEvent {
    PagePressed {
        host: gpui::WindowId,
        at: std::time::Instant,
    },
    Navigate(String),
    Title(String),
    NewTab(String),
    OpenSession(String),
}

pub struct BrowserPane {
    client: Client,
    pane_id: String,
    plugin: Option<Result<Plugin, plugin::Failure>>,
    plugin_display: Option<PluginDisplay>,
    placement: pip::Placement,
    handler: Option<Rc<routes::Handler>>,
    popup_handler: Option<Rc<popup::Handler>>,
    page: Page,
    phase: Phase,
    session_revision: u64,
    host: gpui::AnyWindowHandle,
    #[cfg(target_os = "linux")]
    page_input: Option<Subscription>,
    session: Option<Session>,
    driver: Option<Task<()>>,
    publication: Option<futures::future::Shared<Task<()>>>,
    polling: Option<Task<()>>,
    activation: activation::Activation,
    diagnosis: Option<Task<()>>,
    visibility: Rc<visibility::Visibility>,
    retention: retention::Tracker,
    focus: FocusHandle,
    controls: Option<Controls>,
    subscriptions: Vec<Subscription>,
    dark: bool,
    toolbar_host: ToolbarHost,
    covered: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ToolbarHost {
    Inline,
    Titlebar,
    Floating,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Titlebar {
    pub leading: f32,
    pub trailing: f32,
}

enum Phase {
    Opening,
    Showing,
    Dormant,
    Stopped,
    Failed(error::PageError),
    Closed,
}

type BrowserContext = (Rc<Proxy>, Profile);

struct Session {
    opener_id: Option<String>,
    host: Rc<gpui::AnyWindowHandle>,
    loaded_cookies: u64,
    view: Rc<WebView>,
    browser: Option<BrowserContext>,
    launch: Option<url::Url>,
}

#[cfg(not(target_os = "macos"))]
impl Drop for Session {
    fn drop(&mut self) {
        if self.browser.is_none() && self.launch.is_none() {
            self.view
                .script("window.codevisorHost?.teardown('The tab was closed.')");
        }
    }
}

struct Controls {
    document: document::Document,
    profile: BrowserProfile,
    downloads: Entity<downloads::Downloads>,
    show_downloads: bool,
    history: Entity<history::History>,
    results_scroll: gpui::ScrollHandle,
    address: Entity<InputState>,
    editing: bool,
    last_input: String,
    suggestions: Suggestions,
    query: Option<Task<()>>,
    find_input: Entity<InputState>,
    find: Find,
    viewport: Option<viewport::Viewport>,
    zoom_popover: Option<commands::ZoomPopover>,
}

impl EventEmitter<BrowserEvent> for BrowserPane {}

impl Focusable for BrowserPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl BrowserPane {
    pub fn new(
        client: Client,
        pane_id: String,
        url: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let profile = BrowserProfile::for_client(&client);
        Self::browser(client, pane_id, url, profile, Start::Restore, window, cx)
    }

    pub fn new_with_profile(
        client: Client,
        pane_id: String,
        url: Option<String>,
        profile: BrowserProfile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::browser(
            client,
            pane_id,
            url,
            Some(profile),
            Start::Restore,
            window,
            cx,
        )
    }

    pub fn new_tab(
        client: Client,
        pane_id: String,
        url: Option<String>,
        profile: BrowserProfile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::browser(client, pane_id, url, Some(profile), Start::Load, window, cx)
    }

    fn browser(
        client: Client,
        pane_id: String,
        url: Option<String>,
        profile: Option<BrowserProfile>,
        start: Start,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let page = Page::new(profile.as_ref().and(url.as_deref()));
        let mut pane = Self::init(client, pane_id, None, page, window, cx);
        if let Some(profile) = profile {
            commands::install(cx);
            pane.install_controls(profile, window, cx);
        }
        #[cfg(target_os = "linux")]
        pane.track_page_input(window, cx);
        pane.start(start, window, cx);
        pane
    }

    pub fn plugin(
        client: Client,
        pane_id: String,
        provider_id: String,
        pane_type: String,
        resource_id: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let plugin = Plugin::from_pane(provider_id, pane_type, resource_id);
        Self::host_plugin(client, pane_id, plugin, window, cx)
    }

    pub fn plugin_tab(
        client: Client,
        pane: &desktop_core::navigation::Pane,
        cwd: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let plugin = Plugin::from_tab(pane, cwd);
        Self::host_plugin(client, pane.id.clone(), plugin, window, cx)
    }

    fn host_plugin(
        client: Client,
        pane_id: String,
        plugin: Result<Plugin, plugin::Failure>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pane = Self::init(client, pane_id, Some(plugin), Page::new(None), window, cx);
        pane.subscriptions
            .push(cx.observe_global_in::<Theme>(window, |this, _, cx| {
                let dark = cx.theme().is_dark();
                if dark != this.dark {
                    this.dark = dark;
                    this.apply_theme();
                    cx.notify();
                }
            }));
        #[cfg(target_os = "linux")]
        pane.track_page_input(window, cx);
        pane.start(Start::Load, window, cx);
        pane
    }

    fn init(
        client: Client,
        pane_id: String,
        plugin: Option<Result<Plugin, plugin::Failure>>,
        page: Page,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self {
            host: window.window_handle(),
            #[cfg(target_os = "linux")]
            page_input: None,
            client,
            pane_id,
            plugin_display: plugin
                .as_ref()
                .and_then(|result| result.as_ref().ok())
                .and_then(PluginDisplay::for_plugin),
            handler: None,
            popup_handler: None,
            placement: Default::default(),
            plugin,
            page,
            phase: Phase::Opening,
            session_revision: 0,
            session: None,
            driver: None,
            publication: None,
            polling: None,
            activation: Default::default(),
            diagnosis: None,
            visibility: Rc::default(),
            retention: Default::default(),
            focus: cx.focus_handle(),
            controls: None,
            subscriptions: vec![],
            dark: cx.theme().is_dark(),
            toolbar_host: ToolbarHost::Inline,
            covered: false,
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        if let Some(controls) = &self.controls
            && (controls
                .address
                .read(cx)
                .focus_handle(cx)
                .is_focused(window)
                || controls
                    .find_input
                    .read(cx)
                    .focus_handle(cx)
                    .is_focused(window)
                || controls
                    .viewport
                    .as_ref()
                    .is_some_and(|v| v.focused(window, cx)))
        {
            return;
        }
        self.focus_page(window, cx);
    }

    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.command(commands::Command::Find, window, cx);
    }

    pub fn focus_address(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.command(commands::Command::Location, window, cx);
    }

    #[cfg(target_os = "linux")]
    fn track_page_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.page_input = Some(cx.on_blur(&self.focus, window, |pane, window, _| {
            if pane.host == window.window_handle()
                && window.is_window_active()
                && let Some(session) = &pane.session
            {
                session.view.focus_host();
            }
        }));
    }

    fn focus_page(&self, window: &mut Window, cx: &mut App) {
        if let Some(session) = &self.session
            && matches!(self.phase, Phase::Showing)
        {
            if cfg!(target_os = "linux") || cfg!(target_os = "windows") && session.browser.is_some()
            {
                window.focus(&self.focus, cx);
            }
            session.view.focus(window, cx);
        } else {
            window.focus(&self.focus, cx);
        }
    }

    fn apply_theme(&self) {
        if self.plugin.is_some()
            && let Some(session) = &self.session
        {
            session
                .view
                .script(&plugin::theme_script(&self.pane_id, self.dark));
        }
    }
}
