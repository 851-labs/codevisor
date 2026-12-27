mod account;
mod action;
mod chooser;
mod controls;
mod diagnostics;
mod features;
mod fleet;
mod form;
mod general;
mod grouped;
mod harnesses;
mod loading;
mod login;
mod lookup;
mod machine_page;
mod navigation;
mod notifications;
mod plugins;
mod preferences;
mod saved_previews;
pub use saved_previews::PreviewStatus;
mod projects;
mod routes;
mod shortcuts;
mod skills;
mod updates;

pub use account::{CloudSession, CloudSessionExpired};
pub use features::FeatureFlags;
pub use navigation::{LocalNavigation, SettingsTab, WindowNavigation};
pub use notifications::{NotificationAuthorization, NotificationService};
pub use preferences::SettingsPreferences;
pub use updates::UpdateSummary;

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
use machine_page::MachinePage;
use navigation::{History, Page};
use notifications::preview::State as VoiceState;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SettingsEvent {
    Account,
    Close,
    Changed,
    Connect,
    DismissMachine,
    Machines,
    Sandboxes,
    Theme(String),
    TestNotification,
    MenuBarMode(bool),
    DirectPathsChanged(bool),
    AddProject,
    Setup,
    DeleteAppData,
    Terminal(desktop_core::HarnessTerminal),
}

impl EventEmitter<SettingsEvent> for SettingsPane {}

struct MachineContext {
    client: Client,
    features: Entity<FeatureFlags>,
    name: String,
}

pub struct SettingsPane {
    machine: Option<MachineContext>,
    machine_page: MachinePage,
    plugin_callback_scheme: Option<String>,
    harness_routes: harnesses::HarnessRoutes,
    project_routes: projects::ProjectRoutes,
    projects_dirty: bool,
    update_routes: updates::UpdateRoutes,
    notification_state: notifications::NotificationState,
    voice: VoiceState,
    offered_setups: std::collections::HashSet<String>,
    cloud: Option<CloudSession>,
    preferences: SettingsPreferences,
    network: desktop_ui::LocalNetwork,
    history: History,
    focus: FocusHandle,
    search: Entity<InputState>,
    chooser: Option<Entity<desktop_ui::choices::Picker>>,
    clear_search: bool,
    screen: Option<Box<dyn Screen>>,
    form: Option<Form>,
    install_method: Option<String>,
    confirmation: Option<Confirmation>,
    error: Option<String>,
    message: Option<String>,
    loading: Option<Task<()>>,
    saving: bool,
    loaded_agents: bool,
    poll: Option<Task<()>>,
    updates: usize,
    focus_pending: bool,
    scroll: gpui::ScrollHandle,
}

impl SettingsPane {
    pub fn new(
        features: Entity<FeatureFlags>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let client = features.read(cx).client().clone();
        cx.observe(&features, Self::flags_changed).detach();
        Self::create(
            Some(MachineContext {
                client,
                features,
                name: String::new(),
            }),
            window,
            cx,
        )
    }

    pub fn attach_machine(
        &mut self,
        features: Entity<FeatureFlags>,
        configure: impl FnOnce(&mut Self, &mut Context<Self>),
        cx: &mut Context<Self>,
    ) {
        if self.machine.is_some() {
            return;
        }
        self.set_local_projects(None, cx);
        let client = features.read(cx).client().clone();
        cx.observe(&features, Self::flags_changed).detach();
        self.machine = Some(MachineContext {
            client,
            features,
            name: String::new(),
        });
        configure(self, cx);
        self.refresh(cx);
    }

    pub fn disconnected(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::create(None, window, cx)
    }

    fn create(
        machine: Option<MachineContext>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search"));
        Self::observe_search(&search, cx);
        cx.observe_global::<PreviewStatus>(|_, cx| cx.notify())
            .detach();
        Self::observe_skill_sync(cx);
        let mut pane = Self {
            voice: VoiceState::new(machine.as_ref().map(|m| m.client.clone())),
            machine,
            machine_page: MachinePage::Inactive,
            plugin_callback_scheme: None,
            harness_routes: Default::default(),
            project_routes: Default::default(),
            projects_dirty: false,
            update_routes: Default::default(),
            notification_state: Default::default(),
            offered_setups: Default::default(),
            cloud: None,
            preferences: SettingsPreferences::default(),
            network: Default::default(),
            history: History::default(),
            focus: cx.focus_handle(),
            search,
            chooser: None,
            clear_search: false,
            screen: None,
            form: None,
            install_method: None,
            confirmation: None,
            error: None,
            message: None,
            loading: None,
            saving: false,
            loaded_agents: false,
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
        cx.on_app_quit(|pane, _| {
            pane.leave_voice();
            std::future::ready(())
        })
        .detach();
        cx.on_release(|pane, _| {
            pane.leave_voice();
            if !pane.saving {
                pane.leave_form();
            }
        })
        .detach();
        pane.refresh_flags(cx);
        pane.reload(cx);
        pane
    }

    fn observe_search(search: &Entity<InputState>, cx: &mut Context<Self>) {
        cx.subscribe(search, |this, source, event, cx| {
            if source == this.search && matches!(event, InputEvent::Change) {
                this.scroll.scroll_to_item(0);
                cx.notify();
            }
        })
        .detach();
    }

    pub fn preferences(&self) -> &SettingsPreferences {
        &self.preferences
    }

    fn client(&self) -> Option<&Client> {
        let client = &self.machine.as_ref()?.client;
        (!client.is_runner()).then_some(client)
    }

    pub fn saving(&self) -> bool {
        self.saving || self.voice.saving()
    }

    pub fn busy(&self) -> bool {
        self.saving() || self.has_dialog() || self.machine_page.busy()
    }

    fn has_dialog(&self) -> bool {
        self.form.is_some() || self.confirmation.is_some()
    }

    pub fn set_machine_routes(
        &mut self,
        name: &str,
        mut peers: Vec<(String, Client)>,
        cx: &mut Context<Self>,
    ) {
        if let Some(machine) = &mut self.machine {
            name.clone_into(&mut machine.name);
        }
        self.set_update_routes(peers.clone(), cx);
        peers.retain(|(_, client)| !client.is_runner());
        self.set_harness_routes(peers.clone(), cx);
        self.set_project_routes(peers, cx);
    }

    pub fn set_local_network(&mut self, network: desktop_ui::LocalNetwork, cx: &mut Context<Self>) {
        if network != self.network {
            self.network = network;
            cx.notify();
        }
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
        if tab == SettingsTab::Voice && self.current_tab() == SettingsTab::Voice {
            self.refresh(cx);
            return;
        }
        self.navigate(Page::Tab(tab), cx);
    }

    pub fn show_project(&mut self, id: impl Into<String>, cx: &mut Context<Self>) {
        self.navigate(Page::Project(id.into()), cx);
    }

    pub fn show_harness(&mut self, id: impl Into<String>, cx: &mut Context<Self>) {
        self.navigate(Page::Harness(id.into()), cx);
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.machine_page.active() || self.saving || self.has_dialog() {
            return;
        }
        self.refresh_flags(cx);
        self.reload(cx);
    }

    fn navigate(&mut self, page: Page, cx: &mut Context<Self>) {
        if self.saving() || self.machine_page.busy() {
            return;
        }
        if self.machine_page.active() && self.history.current == page {
            return;
        }
        self.history.visit(page);
        self.open_current(cx);
    }

    fn open_current(&mut self, cx: &mut Context<Self>) {
        self.reset_page();
        self.reload(cx);
    }

    fn reset_page(&mut self) {
        self.chooser = None;
        self.leave_voice();
        self.leave_form();
        self.loading = None;
        self.poll = None;
        self.machine_page = MachinePage::Inactive;
        self.install_method = None;
        self.confirmation = None;
        self.screen = None;
        self.focus_pending = true;
        self.clear_search = true;
        self.message = None;
        self.scroll = gpui::ScrollHandle::new();
    }

    fn display(&mut self, screen: Box<dyn Screen>, cx: &mut Context<Self>) {
        self.chooser = None;
        if let Some(count) = screen.update_count() {
            self.updates = count;
        }
        self.poll = screen.in_progress().then(|| {
            cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(std::time::Duration::from_secs(2))
                    .await;
                let _ = weak.update(cx, |pane, cx| {
                    if !pane.busy() && pane.loading.is_none() {
                        pane.reload(cx);
                    }
                });
            })
        });
        let setup = if self.screen.is_none() && !self.busy() {
            screen.first_setup().and_then(|(id, action)| {
                self.offered_setups.insert(id.to_owned()).then_some(action)
            })
        } else {
            None
        };
        self.screen = Some(screen);
        if let Some(action) = setup {
            action.invoke(self, cx);
        }
    }

    fn edit(&mut self, form: Form, cx: &mut Context<Self>) {
        self.focus_pending = true;
        self.form = Some(form);
        self.error = None;
        self.message = None;
        self.scroll = gpui::ScrollHandle::new();
        cx.notify();
    }

    fn leave_form(&mut self) {
        if let Some(cancel) = self.form.take().and_then(|form| form.cancel) {
            desktop_core::spawn(cancel);
        }
    }

    pub fn dismiss(&mut self, cx: &mut Context<Self>) {
        if self.prepare_close(cx) {
            cx.emit(SettingsEvent::Close);
        }
    }

    pub fn prepare_close(&mut self, cx: &mut Context<Self>) -> bool {
        if self.saving() {
            return false;
        }
        if self.machine_page.busy() {
            cx.emit(SettingsEvent::DismissMachine);
            return false;
        }
        if !self.has_dialog() {
            self.leave_voice();
            return true;
        }
        self.error = None;
        self.focus_pending = true;
        if self.confirmation.take().is_none()
            && let Some(form) = self.form.take()
        {
            self.scroll = gpui::ScrollHandle::new();
            self.message = None;
            if let Some(cancel) = form.cancel {
                self.run(cx, cancel, |pane, (), cx| pane.saved(cx));
            }
        }
        self.refresh_changed_projects(cx);
        cx.notify();
        false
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
        if self.machine.is_some() && self.current_tab() == SettingsTab::Voice {
            self.mount_voice(window, cx);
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
        self.mount_provider_search(window, cx);
        self.layout(cx)
    }
}
