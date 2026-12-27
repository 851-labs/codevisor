mod account;
mod attention;
mod callbacks;
mod connections;
mod form;
mod machines;
pub(crate) use machines::Routes;
mod onboarding;
mod palette;
mod projects;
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
    AppContext, Context, Entity, FontWeight, Render, Styled, Task, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable,
    button::{Button, ButtonVariants},
    checkbox::Checkbox,
    input::{Input, InputEvent, InputState},
};
use gpui_kit_assets::IconName;
use std::env;

#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
pub(crate) async fn frame_machine(client: &Client) -> Option<Machine> {
    match readiness::probe(client).await {
        readiness::Status::Ready(machine) => Some(machine),
        _ => None,
    }
}

pub struct Shell {
    history: crate::desk::history::WindowHistory,
    settings: Option<gpui::WeakEntity<crate::desk::settings::Scene>>,
    settings_history: Option<desktop_settings::WindowNavigation>,
    guide: onboarding::Guide,
    metrics: Option<Entity<crate::metrics::DebugMetrics>>,
    connection_overlay: Option<Overlay>,
    local_projects: Option<gpui::WeakEntity<Desk>>,
    tray: Option<Task<()>>,
    save_bounds: Option<Task<()>>,
    #[cfg(feature = "voice")]
    calls: Entity<desktop_voice::VoiceCallCenter>,
    notifications: desktop_notifications::ChatNotificationManager,
    profile: Entity<Profile>,
    worktree: Option<connections::Worktree>,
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
                    weak.update(cx, |shell, cx| shell.receive_callback(&url, w, cx))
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
                        if shell.open_session(
                            &target.server_id,
                            &target.session_id,
                            None,
                            window,
                            cx,
                        ) {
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
            |this, calls, event: &desktop_voice::OpenChat, w, cx| {
                if let Some((connection, target)) = event.resolve(calls.read(cx))
                    && this.open_session(
                        &target.server_id,
                        &target.session_id,
                        Some(connection),
                        w,
                        cx,
                    )
                {
                    tray::show(w, cx);
                    cx.notify();
                }
            },
        )
        .detach();
        cx.set_global(profile.preferences.project_choices.clone());
        profile.previews.observe(cx);
        cx.observe_global::<desktop_settings::PreviewStatus>(|shell, cx| {
            if *cx.global::<desktop_settings::PreviewStatus>()
                == desktop_settings::PreviewStatus::CleanupFailed
            {
                shell.profile.update(cx, |profile, cx| {
                    profile.change_settings(cx, |settings| settings.save_chat_previews = false)
                });
            }
        })
        .detach();
        Self::listen_for_project_defaults(cx);
        cx.observe_global_in::<crate::confirm::Confirming>(window, Self::resume_questions)
            .detach();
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
            settings_history: None,
            guide: onboarding::Guide::default(),
            tray: None,
            save_bounds: None,
            metrics: None,
            connection_overlay: None,
            local_projects: None,
            #[cfg(feature = "voice")]
            calls,
            notifications,
            worktree: connections::Worktree::current(&profile),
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
        if let Some(worktree) = shell.worktree.as_ref().and_then(|server| {
            server.startup(
                shell.profile.read(cx).preferences.packaged_server.as_ref(),
                automatic.is_none() && env::var_os("CODEVISOR_DESKTOP_PICK_SERVER").is_none(),
            )
        }) {
            shell.connect_worktree(worktree, window, cx);
        } else if let Some(server) = automatic {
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
}

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let standalone = self.guide.pane.is_some() || self.current.is_none();
        let available = self.connection_commands_available(window, cx);
        if !available && !self.choosing_project() {
            self.connection_overlay = None;
        }
        let menu = if self.resetting {
            crate::desk::menu::State::default().render(window, cx)
        } else if self.choosing_project() {
            crate::desk::menu::State::project_picker().render(window, cx)
        } else if standalone {
            crate::desk::menu::State::shell_window(
                available,
                self.metrics.is_some(),
                self.local_project_index(cx).is_some(),
            )
            .render(window, cx)
        } else {
            None
        };
        let body = if self.resetting {
            column()
                .relative()
                .child(
                    div()
                        .absolute()
                        .top_0()
                        .w_full()
                        .h(px(appearance::TITLEBAR_HEIGHT))
                        .map(desktop_ui::titlebar),
                )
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
        } else if let Some(panel) = self.guest_return_panel(cx) {
            panel.into_any_element()
        } else if let Some(title) = self.machines.interrupted_machine() {
            self.interrupted_panel(title, cx).into_any_element()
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
                    d.child(modal.render(
                        window,
                        cx.listener(|this, _, w, cx| this.close_account(w, cx)),
                        cx,
                    ))
                },
            )
            .children(self.metrics.clone())
            .when_some(self.connection_overlay.as_ref(), |d, overlay| {
                d.child(overlay.render(
                    window,
                    cx.listener(|shell, _, w, cx| {
                        if shell.choosing_project() {
                            shell.close_local_project(w, cx);
                        }
                    }),
                    cx,
                ))
            })
    }
}
