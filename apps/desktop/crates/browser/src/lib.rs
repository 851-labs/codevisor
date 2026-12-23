//! Browser and plugin panes. Keep the entity when switching tabs to preserve
//! page state. Subscribe to BrowserEvent before the next GPUI update.

mod address;
mod commands;
mod cookies;
mod downloads;
mod driver;
mod error;
mod find;
mod history;
pub use history::BrowserProfile;
mod location;
mod navigation;
mod platform;
mod plugin;
mod privacy;
mod suggestions;
mod toolbar;
mod view;

use cookies::Profile;
use desktop_core::Client;
use find::Find;
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, Subscription, Task, Window,
};
use gpui_component::{ActiveTheme, Theme, input::InputState};
use navigation::{Page, Proxy};
use platform::WebView;
use plugin::Plugin;
use std::{cell::Cell, rc::Rc, time::Instant};
use suggestions::Suggestions;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BrowserEvent {
    Navigate(String),
    Title(String),
    NewTab(String),
    OpenSession(String),
}

pub struct BrowserPane {
    client: Client,
    pane_id: String,
    plugin: Option<Result<Plugin, plugin::Failure>>,
    page: Page,
    phase: Phase,
    session: Option<Session>,
    driver: Option<Task<()>>,
    publication: Option<futures::future::Shared<Task<()>>>,
    polling: Option<Task<()>>,
    activation: Option<Task<()>>,
    diagnosis: Option<Task<()>>,
    hidden: Rc<Cell<Option<Instant>>>,
    focus: FocusHandle,
    controls: Option<Controls>,
    subscriptions: Vec<Subscription>,
    dark: bool,
    hosted_toolbar: bool,
    covered: bool,
}

/// Space reserved by the window for its own controls, in logical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Titlebar {
    pub leading: f32,
    pub trailing: f32,
}

enum Phase {
    Opening,
    Showing,
    Stopped,
    Failed(error::PageError),
    Closed,
}

struct Session {
    view: Rc<WebView>,
    browser: Option<(Proxy, Profile)>,
    launch: Option<url::Url>,
}

struct Controls {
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
    zoom_popover: Option<Task<()>>,
}

impl EventEmitter<BrowserEvent> for BrowserPane {}

impl Focusable for BrowserPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl BrowserPane {
    /// Open an ordinary browser tab. The machine's last published location
    /// wins over the descriptor unless the user has already navigated.
    pub fn new(
        client: Client,
        pane_id: String,
        url: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let profile = BrowserProfile::for_client(&client);
        Self::browser(client, pane_id, url, profile, window, cx)
    }

    /// Use a stable machine identity even if its direct server address changes.
    pub fn new_with_profile(
        client: Client,
        pane_id: String,
        url: Option<String>,
        profile: BrowserProfile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::browser(client, pane_id, url, Some(profile), window, cx)
    }

    fn browser(
        client: Client,
        pane_id: String,
        url: Option<String>,
        profile: Option<BrowserProfile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pane = Self::init(client, pane_id, None, profile.as_ref().and(url), cx);
        if let Some(profile) = profile {
            commands::install(cx);
            pane.install_controls(profile, window, cx);
        }
        #[cfg(target_os = "linux")]
        pane.track_page_input(window, cx);
        pane.start(true, false, window, cx);
        pane
    }

    /// Accepts the raw workspace record fields, including the "plugin:"
    /// prefix. "plugin-app" records resolve their view from resource_id.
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
        let mut pane = Self::init(client, pane_id, Some(plugin), None, cx);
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
        pane.start(false, false, window, cx);
        pane
    }

    fn init(
        client: Client,
        pane_id: String,
        plugin: Option<Result<Plugin, plugin::Failure>>,
        url: Option<String>,
        cx: &mut Context<Self>,
    ) -> Self {
        Self {
            client,
            pane_id,
            plugin,
            page: Page::new(url.as_deref()),
            phase: Phase::Opening,
            session: None,
            driver: None,
            publication: None,
            polling: None,
            activation: None,
            diagnosis: None,
            hidden: Rc::default(),
            focus: cx.focus_handle(),
            controls: None,
            subscriptions: vec![],
            dark: cx.theme().is_dark(),
            hosted_toolbar: false,
            covered: false,
        }
    }

    /// Focus the embedded document without stealing an address edit.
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
                    .is_focused(window))
        {
            return;
        }
        self.focus_page(window, cx);
    }

    /// The host can also route its workspace Find command here.
    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.command(commands::Command::Find, window, cx);
    }

    /// Focus and select the full location, including the path.
    pub fn focus_address(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.command(commands::Command::Location, window, cx);
    }

    #[cfg(target_os = "linux")]
    fn track_page_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.subscriptions
            .push(cx.on_blur(&self.focus, window, |pane, _, _| {
                if let Some(session) = &pane.session {
                    session.view.focus_host();
                }
            }));
    }

    fn focus_page(&self, window: &mut Window, cx: &mut App) {
        #[cfg(target_os = "linux")]
        window.focus(&self.focus, cx);
        if let Some(session) = &self.session
            && matches!(self.phase, Phase::Showing)
        {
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
