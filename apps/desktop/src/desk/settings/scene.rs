mod lifecycle;
mod machines;
mod projects;

use super::{Desk, Request};
use crate::{
    desk::{Command, menu},
    overlay::Overlay,
    profile::Profile,
};
use desktop_machines::{MachineEvent, MachineRequest};
use desktop_settings::{
    CloudSession, LocalNavigation, SettingsEvent, SettingsPane, SettingsTab, WindowNavigation,
};
use desktop_terminal::TerminalPane;
use gpui::{
    AnyWindowHandle, Context, Entity, EventEmitter, Focusable, Render, WeakEntity, Window, div,
    prelude::*,
};

pub(crate) enum Event {
    Settings(SettingsEvent),
    CloudExpired(desktop_settings::CloudSessionExpired),
    Machine(MachineEvent),
    Access(MachineRequest),
}

impl EventEmitter<Event> for Scene {}

type Owner = Option<WeakEntity<Desk>>;

struct Page {
    owner: Owner,
    view: Entity<SettingsPane>,
}

pub(crate) struct Scene {
    profile: Entity<Profile>,
    cloud: Option<CloudSession>,
    window: Option<AnyWindowHandle>,
    pending: Option<(Owner, Request)>,
    navigation: Option<LocalNavigation>,
    saved: Option<WindowNavigation>,
    page: Option<Page>,
    local_projects: Owner,
    overlay: Option<Overlay>,
    machine_target: Option<Request>,
    closing: bool,
}

impl Scene {
    pub(crate) fn new(
        profile: Entity<Profile>,
        cloud: Option<CloudSession>,
        local_projects: Owner,
        saved: Option<WindowNavigation>,
    ) -> Self {
        Self {
            profile,
            cloud,
            window: None,
            pending: None,
            navigation: None,
            saved,
            page: None,
            local_projects,
            overlay: None,
            machine_target: None,
            closing: false,
        }
    }

    pub(crate) fn view(&self) -> Option<&Entity<SettingsPane>> {
        Some(&self.page.as_ref()?.view)
    }

    pub(crate) fn window_navigation(&self, cx: &gpui::App) -> Option<WindowNavigation> {
        Some(self.view()?.read(cx).window_navigation())
    }

    pub(crate) fn owner(&self) -> Option<&WeakEntity<Desk>> {
        self.page.as_ref()?.owner.as_ref()
    }

    pub(crate) fn closing(&self) -> bool {
        self.closing
    }

    pub(crate) fn set_cloud(&mut self, session: Option<CloudSession>, cx: &mut Context<Self>) {
        self.cloud = session;
        if self.owner().is_none()
            && let Some(view) = self.view()
        {
            view.update(cx, |pane, cx| {
                pane.set_cloud_session(self.cloud.clone(), cx)
            });
        }
    }

    pub(crate) fn connected(&mut self, desk: &Entity<Desk>, cx: &mut Context<Self>) {
        if self.closing {
            return;
        }
        if let Some((owner, _)) = &mut self.pending {
            if owner.is_none() {
                *owner = Some(desk.downgrade());
            }
            return;
        }
        let Some(page) = self.page.as_mut().filter(|page| page.owner.is_none()) else {
            return;
        };
        page.owner = Some(desk.downgrade());
        desk.update(cx, |desk, cx| {
            desk.settings_view = Some(page.view.downgrade());
            page.view.update(cx, |pane, cx| {
                pane.attach_machine(
                    desk.features.clone(),
                    |pane, cx| desk.routes.configure_settings(desk, pane, cx),
                    cx,
                );
            });
        });
    }

    pub(crate) fn request(&mut self, owner: Owner, request: Request, cx: &mut Context<Self>) {
        self.pending = Some((owner, request));
        self.activate(cx);
        cx.notify();
    }

    pub(crate) fn activate(&self, cx: &mut Context<Self>) {
        if let Some(handle) = self.window {
            cx.defer(move |cx| {
                let _ = handle.update(cx, |_, window, _| window.activate_window());
            });
        }
    }

    pub(crate) fn close(&mut self, cx: &mut Context<Self>) {
        self.closing = true;
        self.pending = None;
        if let Some(handle) = self.window {
            cx.defer(move |cx| {
                let _ = handle.update(cx, |_, window, cx| desktop_ui::close_window(window, cx));
            });
        }
    }

    pub(crate) fn attach(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.closing {
            w.remove_window();
            return;
        }
        self.window = Some(w.window_handle());
        w.set_window_title("Settings");
        let scene = cx.weak_entity();
        w.on_window_should_close(cx, move |w, cx| {
            scene
                .update(cx, |scene, cx| {
                    if scene.overlay.is_some() {
                        scene.dismiss(w, cx);
                        return false;
                    }
                    if let Some(view) = scene.view()
                        && !view.update(cx, |pane, cx| pane.prepare_close(cx))
                    {
                        return false;
                    }
                    scene.closing = true;
                    desktop_ui::prepare_close(w, cx)
                })
                .unwrap_or(true)
        });
        cx.observe_window_activation(w, |_, _, cx| cx.notify())
            .detach();
        self.present(w, cx);
    }

    fn busy(&self, cx: &gpui::App) -> bool {
        self.overlay.is_some() || self.view().is_some_and(|pane| pane.read(cx).busy())
    }

    fn present(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some((owner, mut request)) = self.pending.take() else {
            return;
        };
        if self.busy(cx) || self.closing {
            return;
        }
        if owner.as_ref().is_some_and(|desk| desk.upgrade().is_none()) {
            request = request.disconnected();
        }
        let recovering = self.navigation.is_some() && matches!(request, Request::Open);
        if self.page.as_ref().is_none_or(|page| page.owner != owner) {
            let history = self.saved.take().or_else(|| self.window_navigation(cx));
            let page = if let Some(desk) = owner.as_ref().and_then(WeakEntity::upgrade) {
                let features = desk.read(cx).features.clone();
                let view = cx.new(|cx| SettingsPane::new(features, w, cx));
                desk.update(cx, |desk, cx| {
                    view.update(cx, |pane, cx| {
                        desk.routes.configure_settings(desk, pane, cx)
                    });
                    desk.settings_view = Some(view.downgrade());
                });
                Page { owner, view }
            } else {
                Page {
                    owner: None,
                    view: cx.new(|cx| SettingsPane::disconnected(w, cx)),
                }
            };
            cx.subscribe_in(&page.view, w, Self::event).detach();
            cx.subscribe(
                &page.view,
                |scene, view, expired: &desktop_settings::CloudSessionExpired, cx| {
                    if !scene.closing && scene.view() == Some(&view) {
                        cx.emit(Event::CloudExpired(expired.clone()));
                    }
                },
            )
            .detach();
            let preferences = self.profile.read(cx).preferences.settings.clone();
            let network = self.profile.read(cx).preferences.local_network();
            if page.owner.is_none() {
                self.configure_local_projects(&page.view, cx);
            }
            page.view.update(cx, |v, cx| {
                if let Some(scheme) = desktop_ui::browser_sign_in::scheme(cx) {
                    v.set_plugin_callback_scheme(&scheme);
                }
                v.set_preferences(preferences, cx);
                cx.subscribe(
                    &self.profile,
                    |pane, _, settings: &desktop_settings::SettingsPreferences, cx| {
                        if pane.preferences() != settings {
                            pane.set_preferences(settings.clone(), cx);
                        }
                    },
                )
                .detach();
                v.set_local_network(network, cx);
                v.set_cloud_session(self.cloud.clone(), cx);
                if let Some(saved) = self.navigation.take() {
                    v.restore_navigation(saved, w, cx);
                } else if let Some(history) = history {
                    v.restore_window_navigation(history, matches!(request, Request::Open), cx);
                }
            });
            self.page = Some(page);
        }
        let Some(page) = &self.page else {
            return;
        };
        self.machine_target = match &request {
            Request::DesktopSetup | Request::Archive(_) => Some(request.clone()),
            _ => None,
        };
        let tab = page.view.read(cx).current_tab();
        if self.machine_target.as_ref().and_then(Request::target_tab) == Some(tab)
            && let Some(view) = self.machine_page(cx)
        {
            Self::open_target(&mut self.machine_target, &view, tab, cx);
            view.read(cx).focus_handle(cx).focus(w, cx);
            return;
        }
        page.view.update(cx, |pane, cx| match request {
            Request::Open => {}
            Request::Tab(tab) => pane.show(tab, cx),
            Request::Claude => pane.sign_in_to_claude(cx),
            Request::Project(id) => pane.show_project(id, cx),
            Request::Plugin { connection, server } => pane.show_plugin(connection, server, cx),
            Request::Accounts { machine, harness } => {
                pane.open_harness_accounts(&machine, &harness, w, cx)
            }
            Request::DesktopSetup => pane.show(SettingsTab::Machines, cx),
            Request::Archive(_) => pane.show(SettingsTab::Sandboxes, cx),
        });
        if !recovering {
            page.view.read(cx).focus_handle(cx).focus(w, cx);
        }
    }

    fn event(
        &mut self,
        view: &Entity<SettingsPane>,
        event: &SettingsEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.closing || self.view() != Some(view) {
            return;
        }
        match event {
            SettingsEvent::DismissMachine => self.dismiss_machine(cx),
            SettingsEvent::AddProject => self.add_project(w, cx),
            SettingsEvent::Close => self.close(cx),
            SettingsEvent::Machines | SettingsEvent::Sandboxes => {
                self.machines(matches!(event, SettingsEvent::Sandboxes), w, cx)
            }
            SettingsEvent::Terminal(terminal) => {
                let Some(desk) = self.owner().and_then(WeakEntity::upgrade) else {
                    return;
                };
                let desk = desk.read(cx);
                let platform = desk.machine.platform.clone();
                let client = desk.client.clone();
                let term = cx.new(|cx| {
                    TerminalPane::managed(client, terminal.clone(), w, cx)
                        .with_server_platform(&platform)
                });
                term.update(cx, |v, cx| v.focus(w, cx));
                self.overlay = Some(Overlay::new(term, 760., 480.));
                cx.notify();
            }
            event => cx.emit(Event::Settings(event.clone())),
        }
    }

    fn dismiss(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.overlay.take().is_some() {
            if let Some(view) = self.view() {
                view.read(cx).focus_handle(cx).focus(w, cx);
            }
            cx.notify();
        } else if let Some(view) = self.view() {
            view.update(cx, |pane, cx| pane.dismiss(cx));
        }
    }

    fn command(&mut self, command: &Command, w: &mut Window, cx: &mut Context<Self>) {
        match command {
            Command::Close => self.dismiss(w, cx),
            Command::Account => cx.emit(Event::Settings(SettingsEvent::Account)),
            Command::ShowSettings(tab) if !self.busy(cx) => {
                if let Some(view) = self.view() {
                    view.update(cx, |pane, cx| pane.show(*tab, cx));
                }
            }
            Command::Settings => {}
            _ => cx.propagate(),
        }
    }
}

impl Render for Scene {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.present(w, cx);
        desktop_ui::column()
            .relative()
            .size_full()
            .key_context("Desktop")
            .children(menu::State::settings_window().render(w, cx))
            .on_action(cx.listener(Self::command))
            .on_action(|_: &menu::Minimize, w, _| w.minimize_window())
            .on_action(|_: &menu::Zoom, w, _| w.zoom_window())
            .on_action(|_: &menu::FullScreen, w, _| w.toggle_fullscreen())
            .child(
                div()
                    .min_h_0()
                    .flex_1()
                    .w_full()
                    .children(self.view().cloned()),
            )
            .when_some(self.overlay.as_ref(), |panel, overlay| {
                panel
                    .on_key_down(cx.listener(|scene, key: &gpui::KeyDownEvent, w, cx| {
                        if key.keystroke.key == "escape" {
                            scene.dismiss(w, cx);
                            cx.stop_propagation();
                        }
                    }))
                    .child(overlay.render(
                        w,
                        cx.listener(|scene, _, w, cx| scene.dismiss(w, cx)),
                        cx,
                    ))
            })
    }
}
