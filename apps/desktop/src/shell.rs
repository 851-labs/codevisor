use crate::{
    appearance,
    desk::{Desk, DeskEvent},
    profile::Profile,
};
use desktop_core::{Client, navigation::Machine};
use desktop_ui::{column, icon, muted, row, run_in};
use gpui::{
    AppContext, Context, Entity, FontWeight, Render, Styled, Task, Window, WindowControlArea, div,
    prelude::*, px,
};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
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
    desks: Vec<(String, Entity<Desk>)>,
    current: Option<usize>,
    connecting: Option<Task<()>>,
    error: Option<String>,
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
                        if let Some(i) = shell.current
                            && shell.desks[i]
                                .1
                                .update(cx, |desk, cx| desk.handle_callback(&url, cx))
                        {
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
                        if let Some(index) = shell
                            .desks
                            .iter()
                            .position(|(_, d)| d.read(cx).machine_id() == target.server_id)
                        {
                            shell.select(Some(index), window, cx);
                            window.activate_window();
                            shell.desks[index].1.update(cx, |desk, cx| {
                                desk.pick_session(&target.session_id, window, cx)
                            });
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
                    .position(|(_, d)| d.read(cx).machine_id() == event.server_id)
                {
                    this.select(Some(index), w, cx);
                    w.activate_window();
                    this.desks[index]
                        .1
                        .update(cx, |desk, cx| desk.pick_session(&event.session_id, w, cx));
                }
            },
        )
        .detach();
        let mut shell = Self {
            #[cfg(feature = "voice")]
            calls,
            notifications,
            profile: cx.new(|_| profile),
            address,
            token,
            desks: Vec::new(),
            current: None,
            connecting: None,
            error: None,
        };
        if let Some(server) = automatic {
            shell.connect(server, env::var("CODEVISOR_DESKTOP_TOKEN").ok(), window, cx);
        } else {
            shell
                .address
                .update(cx, |input, cx| input.focus(window, cx));
        }
        shell
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.connecting.is_some() {
            return;
        }
        let address = self.address.read(cx).value().to_string();
        let token = self.token.read(cx).value().to_string();
        self.connect(address, Some(token), window, cx);
    }

    fn connect(
        &mut self,
        address: String,
        token: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.error = None;
        self.connecting = Some(run_in(
            window,
            cx,
            async move {
                let client = Client::new(&address, token)?;
                let machine: Machine = client.get("/v1/info").await?;
                Ok((client, machine))
            },
            |this, result, window, cx| {
                this.connecting = None;
                match result {
                    Ok((client, machine)) => {
                        this.connected(client, machine, window, cx);
                    }
                    Err(e) => this.error = Some(format!("{e:#}")),
                }
            },
        ));
        cx.notify();
    }

    fn connected(
        &mut self,
        client: Client,
        machine: Machine,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.token
            .update(cx, |input, cx| input.set_value("", window, cx));
        self.profile.update(cx, |profile, _| {
            profile.preferences.last_server = Some(client.base_url().to_owned());
            profile.save();
        });
        let title = machine.name.clone();
        let desk = cx.new(|cx| {
            Desk::new(
                client,
                machine,
                self.profile.clone(),
                self.notifications.clone(),
                #[cfg(feature = "voice")]
                self.calls.clone(),
                window,
                cx,
            )
        });
        cx.subscribe_in(&desk, window, |this, _, event: &DeskEvent, window, cx| {
            match event {
                DeskEvent::Reset => {
                    this.profile.update(cx, |p, _| {
                        p.preferences = Default::default();
                        p.save();
                    });
                    this.select(None, window, cx);
                    this.desks.clear();
                    this.address.update(cx, |i, cx| i.set_value("", window, cx));
                    appearance::set("system", cx);
                }
                DeskEvent::OtherServer => {
                    this.select(None, window, cx);
                    this.address
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    this.address.update(cx, |input, cx| input.focus(window, cx));
                }
                DeskEvent::Connect(url, token) => {
                    this.connect(url.clone(), token.clone(), window, cx)
                }
            }
            cx.notify();
        })
        .detach();
        self.desks.push((title, desk));
        self.select(Some(self.desks.len() - 1), window, cx);
        cx.notify();
    }

    fn select(&mut self, index: Option<usize>, window: &mut Window, cx: &mut Context<Self>) {
        if self.current == index {
            return;
        }
        if let Some(i) = self.current {
            self.desks[i]
                .1
                .update(cx, |desk, cx| desk.set_visible(false, window, cx));
        }
        self.current = index;
        if let Some(i) = index {
            self.desks[i]
                .1
                .update(cx, |desk, cx| desk.set_visible(true, window, cx));
        }
        cx.notify();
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
                    .children(self.desks.iter().enumerate().map(|(i, (name, _))| {
                        row()
                            .id(("connected", i))
                            .gap_2()
                            .p_2()
                            .rounded_md()
                            .cursor_pointer()
                            .hover(|d| d.bg(cx.theme().muted))
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.select(Some(i), window, cx);
                                this.error = None;
                                cx.notify();
                            }))
                            .child(icon(IconName::Monitor, 16.))
                            .child(name.clone())
                    })),
            )
    }
}

impl Render for Shell {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(index) = self.current
            && self.connecting.is_none()
            && self.error.is_none()
        {
            return self.desks[index].1.clone().into_any_element();
        }
        self.form(cx).into_any_element()
    }
}
