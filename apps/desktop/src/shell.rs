mod account;
mod attention;
mod connections;
mod machines;
pub(crate) use machines::Routes;
mod onboarding;
mod readiness;
mod remember;
mod reset;
mod selection;
mod settings;
mod shutdown;
pub(crate) mod tray;

use crate::overlay::Overlay;
use crate::{
    appearance,
    desk::{Desk, DeskEvent},
    profile::Profile,
};
pub(crate) use account::CloudAccess;
use connections::{ConnectionAttempt, Server};
use desktop_account::AccountPane;
use desktop_core::{Client, navigation::Machine};
use desktop_ui::{column, icon, muted, row, run_in};
use gpui::{
    AppContext, Context, Entity, FontWeight, Render, Styled, Task, Window, WindowControlArea, div,
    prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable,
    button::{Button, ButtonVariants},
    checkbox::Checkbox,
    input::{Input, InputEvent, InputState},
};
use gpui_kit_assets::IconName;
use std::env;

pub struct Shell {
    history: crate::desk::history::WindowHistory,
    settings: Option<gpui::WeakEntity<crate::desk::settings::Scene>>,
    guide: onboarding::Guide,
    metrics: Option<Entity<crate::metrics::DebugMetrics>>,
    tray: Option<Task<()>>,
    #[cfg(feature = "voice")]
    calls: Entity<desktop_voice::VoiceCallCenter>,
    notifications: desktop_notifications::ChatNotificationManager,
    profile: Entity<Profile>,
    recovery_focus: gpui::FocusHandle,
    address: Entity<InputState>,
    token: Entity<InputState>,
    desks: Vec<Server>,
    machines: machines::Machines,
    account: Option<Entity<AccountPane>>,
    cloud: Option<CloudAccess>,
    showing_account: bool,
    current: Option<usize>,
    connecting: Option<ConnectionAttempt>,
    error: Option<String>,
    remember: bool,
    resetting: bool,
    reset_error: Option<String>,
    restoring_cloud: Option<Task<()>>,
    warning: Option<String>,
}

impl Shell {
    fn toggle_metrics(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.metrics.take().is_none() {
            self.metrics = Some(cx.new(|cx| crate::metrics::DebugMetrics::new(window, cx)));
        }
        if let Some(index) = self.current {
            self.desks[index].desk.update(cx, |desk, cx| {
                desk.set_debug_visible(self.metrics.is_some(), cx)
            });
        }
        cx.notify();
    }

    pub fn new(
        profile: Profile,
        mut callbacks: tokio::sync::mpsc::Receiver<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        tray::register(window, cx);
        cx.spawn_in(window, async move |weak, cx| {
            while let Some(url) = callbacks.recv().await {
                let result = cx.update(|w, cx| {
                    weak.update(cx, |shell, cx| {
                        if shell.receive_callback(&url, w, cx) {
                            tray::show(w, cx);
                        }
                    })
                });
                if !matches!(result, Ok(Ok(()))) {
                    break;
                }
            }
        })
        .detach();
        let automatic = env::var("CODEVISOR_DESKTOP_SERVER")
            .ok()
            .filter(|value| !value.is_empty());
        let address = automatic
            .clone()
            .or_else(|| profile.preferences.last_server.clone())
            .unwrap_or_default();
        let address = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("http://127.0.0.1:49361")
                .default_value(address)
        });
        let token = cx.new(|cx| {
            InputState::new(window, cx)
                .masked(true)
                .placeholder("Connection token, if required")
        });
        for input in [&address, &token] {
            cx.subscribe_in(input, window, |this, _, event: &InputEvent, window, cx| {
                if matches!(event, InputEvent::PressEnter { .. }) {
                    this.submit(window, cx)
                }
            })
            .detach();
        }
        cx.observe_window_activation(window, |shell, window, cx| {
            if window.is_window_active()
                && !shell.resetting
                && shell
                    .account
                    .as_ref()
                    .is_some_and(|account| account.read(cx).connection_needs_recovery())
            {
                shell.network_changed(cx);
            }
            cx.notify();
        })
        .detach();
        cx.observe_window_appearance(window, |this, _, cx| {
            if !matches!(
                this.profile.read(cx).preferences.settings.theme.as_str(),
                "light" | "dark"
            ) {
                appearance::set("system", cx);
            }
        })
        .detach();
        desktop_bots::MachineFavorites::install(&profile.dir, cx);
        desktop_settings::SettingsPane::configure_plugin_consent(&profile.dir, cx);
        let (notifications, mut activations) =
            desktop_notifications::ChatNotificationManager::for_profile(&profile.dir);
        desktop_settings::SettingsPane::configure_notifications(
            &profile.dir,
            notifications.clone(),
            cx,
        );
        cx.spawn_in(window, async move |weak, cx| {
            while let Some(target) = activations.recv().await {
                let result = cx.update(|window, cx| {
                    weak.update(cx, |shell, cx| {
                        if shell.open_session(&target.server_id, &target.session_id, window, cx) {
                            tray::show(window, cx);
                            cx.notify();
                        }
                    })
                });
                if !matches!(result, Ok(Ok(()))) {
                    break;
                }
            }
        })
        .detach();
        #[cfg(feature = "voice")]
        let calls = cx.new(|cx| {
            let mut calls = desktop_voice::VoiceCallCenter::new(cx);
            if let Some([x, y]) = profile.preferences.voice_panel {
                calls.restore_position(desktop_voice::PanelPosition { x, y });
            }
            calls
        });
        #[cfg(feature = "voice")]
        cx.subscribe(
            &calls,
            |shell, _, point: &desktop_voice::PanelPosition, cx| {
                if point.x.is_finite() && point.y.is_finite() {
                    shell.profile.update(cx, |profile, _| {
                        profile.preferences.voice_panel = Some([point.x, point.y]);
                        profile.save();
                    });
                }
            },
        )
        .detach();
        #[cfg(feature = "voice")]
        cx.subscribe_in(
            &calls,
            window,
            |this, _, event: &desktop_voice::OpenChat, w, cx| {
                if let Some(index) = this
                    .desks
                    .iter()
                    .position(|server| server.desk.read(cx).machine_id() == event.server_id)
                {
                    this.select(Some(index), w, cx);
                    tray::show(w, cx);
                    this.desks[index]
                        .desk
                        .update(cx, |desk, cx| desk.pick_session(&event.session_id, w, cx));
                }
            },
        )
        .detach();
        cx.set_global(profile.preferences.project_choices.clone());
        cx.observe_global::<desktop_projects::ProjectPreferences>(|shell, cx| {
            let projects = cx.global::<desktop_projects::ProjectPreferences>().clone();
            shell.profile.update(cx, |profile, _| {
                if profile.preferences.project_choices != projects {
                    profile.preferences.project_choices = projects;
                    profile.save();
                }
            });
        })
        .detach();
        let mut shell = Self {
            history: Default::default(),
            settings: None,
            guide: onboarding::Guide::default(),
            tray: None,
            metrics: None,
            #[cfg(feature = "voice")]
            calls,
            notifications,
            profile: cx.new(|_| profile),
            recovery_focus: cx.focus_handle(),
            address,
            token,
            desks: Vec::new(),
            machines: Default::default(),
            account: None,
            cloud: None,
            showing_account: false,
            current: None,
            connecting: None,
            error: None,
            remember: false,
            resetting: false,
            reset_error: None,
            restoring_cloud: None,
            warning: None,
        };
        shell.route_shutdown(window, cx);
        if shell.profile.read(cx).reset_pending() {
            shell.reset(window, cx);
            return shell;
        }
        shell.retry_deletions(cx);
        if shell.profile.read(cx).preferences.settings.menu_bar_mode {
            shell.menu_bar_mode(true, window, cx);
        }
        if env::var_os("CODEVISOR_DESKTOP_WELCOME").is_some() {
            shell.show_setup(window, cx);
            return shell;
        }
        shell.restore_account(window, cx);
        if let Some(server) = automatic {
            shell.connect(server, env::var("CODEVISOR_DESKTOP_TOKEN").ok(), window, cx);
        } else if !shell.resume_server(window, cx)
            && (env::var_os("CODEVISOR_DESKTOP_PICK_SERVER").is_some()
                || !shell.welcome(window, cx))
        {
            shell
                .address
                .update(cx, |input, cx| input.focus(window, cx));
        }
        shell
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.resetting || self.connecting.is_some() {
            return;
        }
        let address = self.address.read(cx).value().to_string();
        let token = self.token.read(cx).value().to_string();
        self.connect_manually(address, token, window, cx);
    }

    fn form(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let busy = self.connecting.is_some();
        column()
            .size_full()
            .items_center()
            .justify_center()
            .bg(cx.theme().background)
            .child(
                div()
                    .absolute()
                    .top_0()
                    .w_full()
                    .h(px(52.))
                    .window_control_area(WindowControlArea::Drag),
            )
            .child(
                column()
                    .gap(px(12.))
                    .w(px(390.))
                    .child(
                        column()
                            .items_center()
                            .gap(px(12.))
                            .mb_3()
                            .child(
                                icon(IconName::PanelsTopLeft, 42.).text_color(cx.theme().primary),
                            )
                            .child(
                                div()
                                    .font_weight(FontWeight::BOLD)
                                    .text_size(px(23.))
                                    .child("Connect to Codevisor"),
                            )
                            .child(muted("Choose the server where your agents run.", cx)),
                    )
                    .child(
                        Input::new(&self.address)
                            .aria_label("Server address")
                            .disabled(busy),
                    )
                    .child(
                        Input::new(&self.token)
                            .aria_label("Connection token")
                            .disabled(busy),
                    )
                    .child(
                        Checkbox::new("save-server")
                            .label("Remember this connection on this device")
                            .checked(self.remember)
                            .disabled(busy)
                            .on_change(cx.listener(|this, remember, _, cx| {
                                this.remember = *remember;
                                cx.notify();
                            })),
                    )
                    .when_some(self.error.clone(), |d, error| {
                        d.child(div().text_color(cx.theme().danger).child(error))
                    })
                    .child(
                        Button::new("connect")
                            .primary()
                            .label(if busy { "Connecting…" } else { "Connect" })
                            .loading(busy)
                            .on_click(cx.listener(|this, _, window, cx| this.submit(window, cx))),
                    )
                    .when(Self::cloud_origin().is_some(), |d| {
                        d.child(
                            Button::new("connect-cloud")
                                .label(if self.cloud.is_some() {
                                    "Codevisor Account…"
                                } else if self.restoring_cloud.is_some()
                                    || self
                                        .account
                                        .as_ref()
                                        .is_some_and(|account| account.read(cx).restoring_session())
                                {
                                    "Restoring Codevisor Account…"
                                } else {
                                    "Sign in to Codevisor Cloud…"
                                })
                                .disabled(busy)
                                .on_click(cx.listener(|this, _, w, cx| this.show_account(w, cx))),
                        )
                    })
                    .children(self.remembered_rows(cx))
                    .children(self.connected_rows(cx)),
            )
    }
}

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let standalone = self.guide.pane.is_some() || self.current.is_none();
        let menu = if self.resetting {
            crate::desk::menu::State::default().render(window, cx)
        } else if standalone {
            crate::desk::menu::State::shell_window().render(window, cx)
        } else {
            None
        };
        let body = if self.resetting {
            column()
                .size_full()
                .items_center()
                .justify_center()
                .bg(cx.theme().background)
                .gap(px(12.))
                .child(muted(
                    self.reset_error
                        .clone()
                        .unwrap_or_else(|| "Clearing local app data…".into()),
                    cx,
                ))
                .when(self.reset_error.is_some(), |panel| {
                    panel.child(
                        Button::new("retry-reset")
                            .label("Retry")
                            .on_click(cx.listener(|shell, _, w, cx| shell.reset(w, cx))),
                    )
                })
                .into_any_element()
        } else if let Some(guide) = &self.guide.pane {
            guide.clone().into_any_element()
        } else if let Some(index) = self.current {
            self.desks[index].desk.clone().into_any_element()
        } else if let Some(panel) = self.runner_return_panel(cx) {
            panel.into_any_element()
        } else if let Some(title) = self.machines.interrupted_machine() {
            self.reconnecting(title, cx).into_any_element()
        } else {
            self.form(cx).into_any_element()
        };
        column()
            .relative()
            .size_full()
            .when(standalone && !self.resetting, |root| {
                root.key_context("Desktop")
                    .on_action(cx.listener(Self::app_command))
            })
            .on_action(
                cx.listener(|shell, _: &crate::desk::menu::ShowSetup, w, cx| {
                    if !shell.resetting {
                        shell.show_setup(w, cx);
                    }
                }),
            )
            .on_action(|_: &crate::desk::menu::About, w, cx| {
                let _response = w.prompt(
                    gpui::PromptLevel::Info,
                    "Codevisor Rust Alpha",
                    Some(concat!(
                        "Version ",
                        env!("CARGO_PKG_VERSION"),
                        "\nA desktop client for macOS, Windows, and Linux."
                    )),
                    &["OK"],
                    cx,
                );
            })
            .on_action(|_: &crate::desk::menu::Minimize, w, _| w.minimize_window())
            .on_action(|_: &crate::desk::menu::Zoom, w, _| w.zoom_window())
            .on_action(|_: &crate::desk::menu::FullScreen, w, _| w.toggle_fullscreen())
            .children(menu)
            .child(div().relative().flex_1().min_h_0().w_full().child(body))
            .when_some(self.warning.clone(), |d, warning| {
                d.child(
                    row()
                        .flex_none()
                        .w_full()
                        .rounded_lg()
                        .p_2()
                        .gap_2()
                        .bg(cx.theme().background)
                        .border_1()
                        .border_color(cx.theme().border)
                        .child(div().flex_1().child(warning))
                        .child(Button::new("close-warning").label("Dismiss").on_click(
                            cx.listener(|this, _, _, cx| {
                                this.warning = None;
                                cx.notify();
                            }),
                        )),
                )
            })
            .when_some(
                self.account.as_ref().filter(|_| self.showing_account),
                |d, account| {
                    let modal = Overlay::new(account.clone(), 620., 560.);
                    d.child(
                        modal.render(cx, cx.listener(|this, _, w, cx| this.close_account(w, cx))),
                    )
                },
            )
            .children(self.metrics.clone())
    }
}
