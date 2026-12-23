//! Server-backed settings for a single Codevisor connection.
//! Restore local choices with [SettingsPane::set_preferences] after construction.
//! Save [SettingsPane::preferences] on [SettingsEvent::Changed]. The shell owns
//! the outer dialog, confirmed local data deletion, notifications and terminals.

mod account;
mod action;
mod controls;
mod form;
mod general;
mod harnesses;
mod login;
mod navigation;
mod notifications;
mod plugins;
mod preferences;
mod projects;
mod shortcuts;
mod skills;
mod updates;

pub use account::CloudSession;
pub use navigation::SettingsTab;
pub use preferences::SettingsPreferences;

use action::{Action, Call, Confirmation};
use anyhow::Result;
use controls::{Screen, Ui};
use desktop_core::{Client, segment};
use desktop_ui::{column, icon, muted, row};
use form::{Field, Form, Values};
use gpui::{
    App, Context, Div, Entity, EventEmitter, FocusHandle, Focusable, Render, Task, Window, div,
    prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::ButtonVariants,
    input::{InputEvent, InputState},
};
use navigation::{History, Page};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SettingsEvent {
    Account,
    Close,
    Changed,
    Machines,
    Sandboxes,
    Theme(String),
    TestNotification,
    DeleteAppData,
    Terminal(String),
}

impl EventEmitter<SettingsEvent> for SettingsPane {}

pub struct SettingsPane {
    client: Client,
    cloud: Option<CloudSession>,
    preferences: SettingsPreferences,
    history: History,
    focus: FocusHandle,
    search: Entity<InputState>,
    clear_search: bool,
    screen: Option<Box<dyn Screen>>,
    form: Option<Form>,
    confirmation: Option<Confirmation>,
    error: Option<String>,
    message: Option<String>,
    loading: Option<Task<()>>,
    saving: bool,
    flags: Option<general::Flags>,
    flag_task: Option<Task<()>>,
    poll: Option<Task<()>>,
    updates: usize,
    focus_pending: bool,
    scroll: gpui::ScrollHandle,
}

impl SettingsPane {
    pub fn new(client: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
        cx.subscribe(&search, |this, _, event, cx| {
            if matches!(event, InputEvent::Change) {
                this.scroll.scroll_to_item(0);
                cx.notify();
            }
        })
        .detach();
        let mut pane = Self {
            client,
            cloud: None,
            preferences: SettingsPreferences::default(),
            history: History::default(),
            focus: cx.focus_handle(),
            search,
            clear_search: false,
            screen: None,
            form: None,
            confirmation: None,
            error: None,
            message: None,
            loading: None,
            saving: false,
            flags: None,
            flag_task: None,
            poll: None,
            updates: 0,
            focus_pending: true,
            scroll: gpui::ScrollHandle::new(),
        };
        cx.observe_window_activation(window, |pane, window, cx| {
            if window.is_window_active() && pane.loading.is_none() {
                pane.refresh(cx);
            }
        })
        .detach();
        cx.on_release(|pane, _| {
            if !pane.saving
                && let Some(cancel) = pane.form.take().and_then(|form| form.cancel)
            {
                let client = pane.client.clone();
                desktop_core::spawn(async move {
                    let _ = cancel.send::<Value>(&client).await;
                });
            }
        })
        .detach();
        pane.refresh_flags(cx);
        pane.reload(cx);
        pane
    }

    pub fn preferences(&self) -> &SettingsPreferences {
        &self.preferences
    }

    pub fn set_preferences(
        &mut self,
        mut preferences: SettingsPreferences,
        cx: &mut Context<Self>,
    ) {
        preferences.normalize_appearance();
        self.preferences = preferences;
        cx.notify();
    }

    pub fn show(&mut self, tab: SettingsTab, cx: &mut Context<Self>) {
        match tab {
            SettingsTab::Machines => cx.emit(SettingsEvent::Machines),
            SettingsTab::Sandboxes => cx.emit(SettingsEvent::Sandboxes),
            _ => self.navigate(Page::Tab(tab), cx),
        }
    }

    pub fn show_project(&mut self, id: impl Into<String>, cx: &mut Context<Self>) {
        self.navigate(Page::Project(id.into()), cx);
    }

    pub fn show_harness(&mut self, id: impl Into<String>, cx: &mut Context<Self>) {
        self.navigate(Page::Harness(id.into()), cx);
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if !self.saving && self.form.is_none() && self.confirmation.is_none() {
            self.refresh_flags(cx);
            self.reload(cx);
        }
    }

    fn refresh_flags(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.flag_task = Some(desktop_ui::run(
            cx,
            async move { client.get("/v1/feature-flags").await },
            |pane, result, cx| {
                if let Ok(flags) = result {
                    pane.flags = Some(flags);
                    if !pane.voice_enabled() {
                        pane.history.hide_voice();
                    }
                    if matches!(pane.history.current, Page::Tab(SettingsTab::Voice))
                        && !pane.voice_enabled()
                    {
                        pane.navigate(Page::Tab(SettingsTab::Developer), cx);
                    }
                }
            },
        ));
    }

    fn voice_enabled(&self) -> bool {
        self.flags.as_ref().is_some_and(|f| f.enabled("voice"))
    }

    fn navigate(&mut self, page: Page, cx: &mut Context<Self>) {
        if self.saving {
            return;
        }
        self.history.visit(page);
        self.open_current(cx);
    }

    fn open_current(&mut self, cx: &mut Context<Self>) {
        self.form = None;
        self.confirmation = None;
        self.screen = None;
        self.focus_pending = true;
        self.clear_search = true;
        self.message = None;
        self.scroll = gpui::ScrollHandle::new();
        self.reload(cx);
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.error = None;
        let client = self.client.clone();
        self.poll = None;
        let page = self.history.current.clone();
        if page == Page::Tab(SettingsTab::General) && self.screen.is_none() {
            self.screen = Some(general::local());
        }
        let alpha = self.preferences.alpha_updates_enabled;
        let cloud = self.cloud.clone();
        self.loading = Some(desktop_ui::run(
            cx,
            async move { page.load(&client, alpha, cloud.as_ref()).await },
            |pane, result, cx| {
                pane.loading = None;
                match result {
                    Ok(screen) => pane.display(screen, cx),
                    Err(e) => pane.error = Some(action::failure(&e, "load these settings")),
                }
            },
        ));
        cx.notify();
    }

    fn display(&mut self, screen: Box<dyn Screen>, cx: &mut Context<Self>) {
        if let Some(count) = screen.update_count() {
            self.updates = count;
        }
        self.poll = screen.in_progress().then(|| {
            cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(std::time::Duration::from_secs(2))
                    .await;
                let _ = weak.update(cx, |pane, cx| {
                    if pane.form.is_none()
                        && pane.confirmation.is_none()
                        && !pane.saving
                        && pane.loading.is_none()
                    {
                        pane.reload(cx);
                    }
                });
            })
        });
        self.screen = Some(screen);
    }

    fn edit(&mut self, form: Form, cx: &mut Context<Self>) {
        self.focus_pending = true;
        self.form = Some(form);
        self.error = None;
        self.message = None;
        self.scroll = gpui::ScrollHandle::new();
        cx.notify();
    }

    /// Route Escape or a click on the shell's scrim here so sign-in flows can be cancelled.
    pub fn dismiss(&mut self, cx: &mut Context<Self>) {
        if self.saving {
            return;
        }
        self.error = None;
        self.focus_pending = true;
        if self.confirmation.take().is_none() {
            if let Some(form) = self.form.take() {
                self.scroll = gpui::ScrollHandle::new();
                if let Some(cancel) = form.cancel {
                    cancel.save().invoke(self, cx);
                }
            } else {
                cx.emit(SettingsEvent::Close);
            }
        }
        cx.notify();
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        cx.emit(SettingsEvent::Changed);
        cx.notify();
    }
}

impl Focusable for SettingsPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for SettingsPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.clear_search) {
            self.search.update(cx, |s, cx| s.set_value("", window, cx));
        }
        if let Some(form) = &mut self.form {
            form.mount(window, cx);
        }
        if std::mem::take(&mut self.focus_pending) {
            let field = self
                .form
                .as_ref()
                .filter(|_| self.confirmation.is_none())
                .and_then(|f| f.initial_focus(cx));
            window.focus(field.as_ref().unwrap_or(&self.focus), cx);
        }
        self.layout(cx)
    }
}
