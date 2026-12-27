use super::{Shell, appearance, tray};
use crate::desk::{
    Command,
    settings::{Event, Request, Scene},
};
use desktop_machines::{MachineEvent, MachineRequest};
use desktop_notifications::ChatAttentionKind;
use desktop_settings::SettingsEvent;
use gpui::{Bounds, Context, Entity, Window, WindowBounds, WindowOptions, prelude::*, px, size};
use gpui_component::Root;

impl Shell {
    pub(super) fn app_command(
        &mut self,
        command: &Command,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting {
            return;
        }
        if self.choosing_project() {
            if *command == Command::Close {
                self.close_local_project(w, cx);
            }
            return;
        }
        if *command != Command::Palette {
            self.connection_overlay = None;
        }
        match command {
            Command::Palette => self.toggle_connection_palette(w, cx),
            Command::NewProject => self.open_local_project(w, cx),
            Command::ToggleDebug if self.connection_commands_available(w, cx) => {
                self.toggle_metrics(w, cx)
            }
            Command::Settings => self.open_settings(Request::Open, w, cx),
            Command::ShowSettings(tab) => self.open_settings(Request::Tab(*tab), w, cx),
            Command::Account => {
                tray::show(w, cx);
                self.show_account(w, cx);
            }
            Command::Close => self.close_main(w, cx),
            _ => cx.propagate(),
        }
    }

    pub(super) fn settings(&self) -> Option<Entity<Scene>> {
        self.settings.as_ref()?.upgrade()
    }

    pub(super) fn close_settings(&mut self, cx: &mut Context<Self>) {
        self.settings_history = None;
        if let Some(scene) = self.settings.take().and_then(|weak| weak.upgrade()) {
            scene.update(cx, |scene, cx| scene.close(cx));
        }
    }

    pub(super) fn open_settings(
        &mut self,
        request: Request,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting || crate::confirm::active(cx) {
            return;
        }
        let active = self
            .current
            .and_then(|i| self.desks.get(i))
            .map(|s| &s.desk);
        let owner = if let Request::Plugin { connection, .. } = &request {
            let Some(active) = active else { return };
            let mut eligible = self.desks.iter().filter(|server| {
                let target = &server.desk;
                target.read(cx).accepts_plugin_settings(*connection)
                    && (target == active
                        || active.read(cx).recognizes_peer(*connection, target, cx))
            });
            let Some(owner) = eligible.next() else { return };
            if eligible.next().is_some() {
                return;
            }
            Some(owner.desk.downgrade())
        } else {
            active.map(Entity::downgrade)
        };
        if let Some(scene) = self.settings() {
            if !scene.read(cx).closing() {
                scene.update(cx, |scene, cx| scene.request(owner, request, cx));
                return;
            }
            self.settings_history = scene.read(cx).window_navigation(cx);
        }
        let scene = cx.new(|_| {
            Scene::new(
                self.profile.clone(),
                self.cloud.as_ref().map(|c| c.settings.clone()),
                self.local_projects.clone(),
                self.settings_history.take(),
            )
        });
        self.settings = Some(scene.downgrade());
        scene.update(cx, |scene, cx| scene.request(owner, request, cx));
        cx.subscribe_in(&scene, w, Self::settings_event).detach();
        let id = scene.entity_id();
        cx.observe_release_in(&scene, w, move |shell, closed, w, cx| {
            if shell
                .settings
                .as_ref()
                .is_some_and(|scene| scene.entity_id() == id)
            {
                shell.settings_history = closed.window_navigation(cx);
                shell.settings = None;
                shell.resume_setup(w, cx);
                cx.notify();
            }
        })
        .detach();
        let display_id = w.display(cx).map(|display| display.id());
        let mut bounds = Bounds::centered(display_id, size(px(900.), px(612.)), cx);
        bounds.origin.x = bounds.origin.x.floor();
        bounds.origin.y = bounds.origin.y.floor();
        let opened = cx.open_window(
            WindowOptions {
                display_id,
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(780.), px(560.))),
                #[cfg(target_os = "macos")]
                titlebar: Some(gpui::TitlebarOptions {
                    title: Some("Settings".into()),
                    appears_transparent: true,
                    traffic_light_position: Some(crate::startup::traffic_light_position()),
                }),
                app_id: Some("dev.codevisor.desktop.alpha".into()),
                ..Default::default()
            },
            move |window, cx| {
                scene.update(cx, |scene, cx| scene.attach(window, cx));
                cx.new(|cx| Root::new(scene, window, cx))
            },
        );
        cx.spawn_in(w, async move |weak, cx| match opened.await {
            Ok(handle) => {
                let _ = handle.update(cx, |_, w, _| w.activate_window());
            }
            Err(error) => {
                let _ = cx.update(|w, cx| {
                    let _ = weak.update(cx, |shell, cx| {
                        shell.warning = Some(format!("Could not open Settings. {error}"));
                        tray::show(w, cx);
                        cx.notify();
                    });
                });
            }
        })
        .detach();
    }

    fn settings_event(
        &mut self,
        scene: &Entity<Scene>,
        event: &Event,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting || self.settings().as_ref() != Some(scene) || scene.read(cx).closing() {
            return;
        }
        let index = if let Some(owner) = scene.read(cx).owner() {
            let Some(index) = self
                .desks
                .iter()
                .position(|server| server.desk.downgrade() == *owner)
            else {
                let owner = owner.clone();
                scene.update(cx, |scene, cx| scene.disconnected(&owner, cx));
                return;
            };
            Some(index)
        } else {
            None
        };
        let Some(view) = scene.read(cx).view().cloned() else {
            return;
        };
        match event {
            Event::CloudExpired(expiry) => self.session_expired(expiry, cx),
            Event::Access(request) => {
                if matches!(
                    request,
                    MachineRequest::ReviewKey { .. } | MachineRequest::OpenRemote { .. }
                ) {
                    tray::show(w, cx);
                }
                self.machine_request(request, w, cx);
            }
            Event::Machine(event) => {
                let Some(index) = index else {
                    return;
                };
                if matches!(event, MachineEvent::Changed) {
                    if self.desks[index].desk.read(cx).can_connect_draft() {
                        self.machines_changed(w, cx);
                    }
                    return;
                }
                tray::show(w, cx);
                match event {
                    MachineEvent::Connect(url, token) => {
                        self.connect(url.clone(), token.clone(), w, cx)
                    }
                    MachineEvent::OpenWorkspace(_) | MachineEvent::Desktop(_) => {
                        self.select(Some(index), w, cx);
                        self.desks[index]
                            .desk
                            .update(cx, |desk, cx| desk.machine_destination(event, w, cx));
                    }
                    _ => {}
                }
            }
            Event::Settings(event) => match event {
                SettingsEvent::Setup => {
                    tray::show(w, cx);
                    self.close_settings(cx);
                    self.show_setup(w, cx);
                }
                SettingsEvent::Connect => {
                    tray::show(w, cx);
                    self.show_connections(w, cx);
                }
                SettingsEvent::Account => {
                    tray::show(w, cx);
                    self.show_account(w, cx);
                }
                SettingsEvent::MenuBarMode(enabled) => self.menu_bar_mode(*enabled, w, cx),
                SettingsEvent::DirectPathsChanged(allowed) => {
                    let network = self.profile.update(cx, |profile, _| {
                        profile.preferences.choose_direct_paths(*allowed);
                        profile.save();
                        profile.preferences.local_network()
                    });
                    view.update(cx, |view, cx| view.set_local_network(network, cx));
                    for server in &self.desks {
                        server
                            .desk
                            .update(cx, |desk, cx| desk.set_local_network(network, cx));
                    }
                    #[cfg(feature = "relay")]
                    if let Some(account) = &self.account {
                        account.update(cx, |pane, cx| pane.set_direct_paths_allowed(*allowed, cx));
                    }
                }
                SettingsEvent::Changed | SettingsEvent::Theme(_) => {
                    let preferences = view.read(cx).preferences().clone();
                    if let SettingsEvent::Theme(theme) = event {
                        appearance::set(theme, cx);
                    }
                    let changed = self
                        .profile
                        .read(cx)
                        .preferences
                        .settings
                        .alpha_updates_enabled
                        != preferences.alpha_updates_enabled;
                    self.profile.update(cx, |profile, cx| {
                        profile.change_settings(cx, |settings| *settings = preferences);
                    });
                    if changed {
                        for server in &self.desks {
                            server.desk.update(cx, |desk, cx| desk.refresh_updates(cx));
                        }
                    }
                }
                SettingsEvent::DeleteAppData => {
                    tray::show(w, cx);
                    self.reset(w, cx);
                }
                SettingsEvent::TestNotification => {
                    let response = self.notifications.send_test_notification(
                        ChatAttentionKind::Finished,
                        view.read(cx).preferences().notification_delivery(),
                    );
                    let target = view.downgrade();
                    desktop_ui::run(
                        cx,
                        async move { Ok(response.await) },
                        move |_, result, cx| {
                            let _ = target.update(cx, |pane, cx| {
                                pane.test_notification_result(matches!(result, Ok(true)), cx)
                            });
                        },
                    )
                    .detach();
                }
                SettingsEvent::AddProject
                | SettingsEvent::Close
                | SettingsEvent::Terminal(_)
                | SettingsEvent::Machines
                | SettingsEvent::Sandboxes
                | SettingsEvent::DismissMachine => {}
            },
        }
        cx.notify();
    }
}
