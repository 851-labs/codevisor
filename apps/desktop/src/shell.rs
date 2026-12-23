mod account;
mod connections;
mod remember;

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
    #[cfg(feature = "voice")]
    calls: Entity<desktop_voice::VoiceCallCenter>,
    notifications: desktop_notifications::ChatNotificationManager,
    profile: Entity<Profile>,
    address: Entity<InputState>,
    token: Entity<InputState>,
    desks: Vec<Server>,
    account: Option<Entity<AccountPane>>,
    cloud: Option<CloudAccess>,
    showing_account: bool,
    current: Option<usize>,
    connecting: Option<ConnectionAttempt>,
    error: Option<String>,
    remember: bool,
    restoring_cloud: Option<Task<()>>,
    credential_warning: Option<String>,
}

impl Shell {
    pub fn new(
        profile: Profile,
        mut callbacks: tokio::sync::mpsc::Receiver<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.spawn_in(window, async move |weak, cx| {
            while let Some(url) = callbacks.recv().await {
                let result = cx.update(|w, cx| {
                    weak.update(cx, |shell, cx| {
                        if shell.receive_callback(&url, w, cx) {
                            w.activate_window();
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
        cx.observe_window_appearance(window, |this, _, cx| {
            if !matches!(
                this.profile.read(cx).preferences.settings.theme.as_str(),
                "light" | "dark"
            ) {
                appearance::set("system", cx);
            }
        })
        .detach();
        let (notifications, mut activations) =
            desktop_notifications::ChatNotificationManager::new();
        cx.spawn_in(window, async move |weak, cx| {
            while let Some(target) = activations.recv().await {
                let result = cx.update(|window, cx| {
                    weak.update(cx, |shell, cx| {
                        if shell.open_session(&target.server_id, &target.session_id, window, cx) {
                            window.activate_window();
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
        let calls = cx.new(desktop_voice::VoiceCallCenter::new);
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
                    w.activate_window();
                    this.desks[index]
                        .desk
                        .update(cx, |desk, cx| desk.pick_session(&event.session_id, w, cx));
                }
            },
        )
        .detach();
        let shell_handle = cx.weak_entity();
        window.on_window_should_close(cx, move |w, cx| {
            shell_handle
                .update(cx, |shell, cx| shell.can_close(w, cx))
                .unwrap_or(true)
        });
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
            #[cfg(feature = "voice")]
            calls,
            notifications,
            profile: cx.new(|_| profile),
            address,
            token,
            desks: Vec::new(),
            account: None,
            cloud: None,
            showing_account: false,
            current: None,
            connecting: None,
            error: None,
            remember: false,
            restoring_cloud: None,
            credential_warning: None,
        };
        shell.restore_account(window, cx);
        if let Some(server) = automatic {
            shell.connect(server, env::var("CODEVISOR_DESKTOP_TOKEN").ok(), window, cx);
        } else if !shell.resume_server(window, cx) {
            shell
                .address
                .update(cx, |input, cx| input.focus(window, cx));
        }
        shell
    }

    fn can_close(&mut self, w: &mut Window, cx: &mut Context<Self>) -> bool {
        if crate::confirm::active(cx) {
            return false;
        }
        let preferences = &self.profile.read(cx).preferences;
        if !crate::confirm::confirm_quit(
            cfg!(debug_assertions),
            !preferences.servers.is_empty() || !self.desks.is_empty(),
            preferences.settings.confirm_before_quitting,
        ) {
            return true;
        }
        crate::confirm::ask(
            crate::confirm::Question::Quit,
            w,
            cx,
            |shell, suppress, w, cx| {
                if suppress {
                    shell.profile.update(cx, |profile, _| {
                        profile.preferences.settings.confirm_before_quitting = false;
                        profile.save();
                    });
                }
                w.remove_window();
            },
        );
        false
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.connecting.is_some() {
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
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = if let Some(index) = self.current {
            self.desks[index].desk.clone().into_any_element()
        } else {
            self.form(cx).into_any_element()
        };
        div()
            .relative()
            .size_full()
            .on_action(cx.listener(|shell, _: &crate::desk::menu::Quit, w, cx| {
                if shell.can_close(w, cx) {
                    w.remove_window();
                }
            }))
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
            .child(body)
            .when_some(self.credential_warning.clone(), |d, warning| {
                d.child(
                    row()
                        .absolute()
                        .bottom_2()
                        .left_2()
                        .right_2()
                        .rounded_lg()
                        .p_2()
                        .gap_2()
                        .bg(cx.theme().background)
                        .border_1()
                        .border_color(cx.theme().border)
                        .child(div().flex_1().child(warning))
                        .child(
                            Button::new("close-credential-warning")
                                .label("Dismiss")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.credential_warning = None;
                                    cx.notify();
                                })),
                        ),
                )
            })
            .when_some(
                self.account.as_ref().filter(|_| self.showing_account),
                |d, account| {
                    let modal = Overlay::new(account.clone(), 620., 560.);
                    d.capture_key_down(cx.listener(|this, key: &gpui::KeyDownEvent, w, cx| {
                        if key.keystroke.key == "escape" {
                            this.close_account(w, cx);
                            cx.stop_propagation();
                            w.prevent_default();
                        }
                    }))
                    .child(
                        modal.render(cx, cx.listener(|this, _, w, cx| this.close_account(w, cx))),
                    )
                },
            )
    }
}
