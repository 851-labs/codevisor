use crate::{
    ScreenPane,
    session::{Access, Phase},
};
use desktop_ui::{Spinner, column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName as Icon;

impl Render for ScreenPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut root = column()
            .relative()
            .track_focus(&self.focus)
            .capture_key_down(cx.listener(Self::menu_keys))
            .on_key_down(cx.listener(|pane, e: &KeyDownEvent, w, cx| {
                if !pane.simulator && e.prefer_character_input {
                    return;
                }
                pane.key_event(&e.keystroke, true, e.is_held, w, cx);
            }))
            .on_key_up(cx.listener(|pane, e: &KeyUpEvent, w, cx| {
                pane.key_event(&e.keystroke, false, false, w, cx);
            }))
            .on_modifiers_changed(cx.listener(|pane, e: &ModifiersChangedEvent, w, _| {
                if pane.focus.is_focused(w) && pane.view.live() && pane.menu.is_none() {
                    pane.sync_modifiers(e.modifiers, e.capslock.on);
                }
            }))
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .text_size(px(13.));
        if self.simulator {
            root = root
                .when_some(self.simulator_key_context(), |root, context| {
                    root.key_context(context)
                        .on_action(cx.listener(Self::on_simulator_command))
                })
                .child(self.simulator_view(window, cx));
        } else {
            if self.view.live() {
                root = root.child(self.toolbar(cx));
            }
            if self.control
                && let Access::Denied(reason) = &self.view.access
            {
                root = root.child(
                    row()
                        .px_3()
                        .py_1()
                        .gap_2()
                        .child(muted(reason.clone(), cx))
                        .child(
                            Button::new("request")
                                .small()
                                .label("Request Control")
                                .on_click(cx.listener(|p, _, w, cx| {
                                    p.take_control(w, cx);
                                })),
                        ),
                );
            }
            if let Some(message) = &self.view.notice {
                root = root.child(muted(message.clone(), cx).px_3().py_2());
            }
            if self.view.live()
                && let Some(change) = &self.view.switching
            {
                let banner = row().px_3().py_2().gap_2();
                if let Some(progress) = change.progress() {
                    root = root.child(
                        banner
                            .child(Spinner::new().small())
                            .child(muted(progress, cx)),
                    );
                } else if !self.dismissed_switch
                    && let Some(message) = change.failure()
                {
                    root = root.child(banner.child(muted(message.to_owned(), cx).flex_1()).child(
                        tool(cx, "Hide this message", Icon::X, |p, _, cx| {
                            p.dismissed_switch = true;
                            cx.notify();
                        }),
                    ));
                }
            }
            root = root.child(self.video(window, cx));
        }
        if let Some(message) = &self.alert {
            root = root.child(
                row()
                    .px_3()
                    .py_1()
                    .gap_2()
                    .child(muted(message.clone(), cx))
                    .child(
                        Button::new("dismiss")
                            .small()
                            .label("OK")
                            .on_click(cx.listener(|p, _, _, cx| {
                                p.alert = None;
                                cx.notify();
                            })),
                    ),
            );
        }
        if let Some(draft) = &self.settings {
            root = root.child(self.settings_sheet(draft, cx));
        } else if let Some(menu) = self.menu {
            let overlay = div()
                .absolute()
                .inset_0()
                .occlude()
                .on_any_mouse_down(cx.listener(|p, _, w, cx| {
                    p.menu = None;
                    w.focus(&p.focus, cx);
                    cx.stop_propagation();
                    cx.notify();
                }));
            let card = if self.simulator && menu == "Simulators" {
                self.simulator_picker(cx)
            } else {
                let items = if self.simulator {
                    self.sim_menu(menu, cx)
                } else {
                    self.desktop_menu(menu, window, cx)
                };
                let width = match menu {
                    "Settings" | "Share Clipboard" => 340.,
                    "Connection Details" => 300.,
                    _ => 264.,
                };
                column()
                    .absolute()
                    .right(px(8.))
                    .top(px(36.))
                    .max_h(relative(0.85))
                    .w(px(width))
                    .max_w_full()
                    .p_1()
                    .gap_1()
                    .rounded_lg()
                    .bg(cx.theme().popover)
                    .border_1()
                    .border_color(cx.theme().border)
                    .shadow_lg()
                    .occlude()
                    .child(
                        column()
                            .min_h_0()
                            .max_h(px(600.))
                            .id("screen-menu")
                            .overflow_y_scroll()
                            .children(items),
                    )
            };
            root = root.child(overlay).child(card);
        }
        root
    }
}

pub(super) fn tool(
    cx: &mut Context<ScreenPane>,
    label: &'static str,
    symbol: Icon,
    click: impl Fn(&mut ScreenPane, &mut Window, &mut Context<ScreenPane>) + 'static,
) -> Button {
    Button::new(label)
        .ghost()
        .small()
        .icon(icon(symbol, 15.))
        .tooltip(label)
        .on_click(cx.listener(move |p, _, w, cx| click(p, w, cx)))
}

pub(super) fn menu_button(
    cx: &mut Context<ScreenPane>,
    label: &'static str,
    symbol: Icon,
) -> Button {
    tool(cx, label, symbol, move |pane, window, cx| {
        pane.suspend_input();
        window.focus(&pane.focus, cx);
        pane.menu = Some(label);
        cx.notify();
    })
}

pub(super) fn item(
    cx: &mut Context<ScreenPane>,
    label: impl Into<SharedString>,
    action: impl Fn(&mut ScreenPane, &mut Window, &mut Context<ScreenPane>) + 'static,
) -> AnyElement {
    let label = label.into();
    named_item(cx, label.clone(), label, action)
}

pub(super) fn named_item(
    cx: &mut Context<ScreenPane>,
    id: SharedString,
    label: SharedString,
    action: impl Fn(&mut ScreenPane, &mut Window, &mut Context<ScreenPane>) + 'static,
) -> AnyElement {
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .px_2()
        .py_1()
        .rounded_md()
        .cursor_pointer()
        .hover(|s| s.bg(cx.theme().accent))
        .child(label)
        .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
        .on_click(cx.listener(move |p, _, w, cx| {
            p.menu = None;
            action(p, w, cx);
            cx.notify();
        }))
        .into_any_element()
}

impl ScreenPane {
    fn menu_keys(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.simulator {
            self.simulator_keys(event, window, cx);
            return;
        }
        match event.keystroke.key.as_str() {
            "escape" if self.menu.is_some() || self.settings.is_some() => {
                self.menu = None;
                self.settings = None;
                window.focus(&self.focus, cx);
            }
            "enter" if self.settings.is_some() => self.apply_viewer_settings(window, cx),
            _ => return,
        }
        window.prevent_default();
        cx.stop_propagation();
        cx.notify();
    }

    pub(super) fn video(&self, window: &Window, cx: &mut Context<Self>) -> Div {
        let body = column()
            .flex_1()
            .min_h_0()
            .size_full()
            .items_center()
            .justify_center()
            .overflow_hidden();
        if self.view.picture.is_some() {
            return body.child(self.surface(window, cx));
        }
        if self.simulator {
            let overlay = column()
                .absolute()
                .inset_0()
                .items_center()
                .justify_center()
                .text_center()
                .text_color(rgb(0xffffff))
                .gap_2()
                .px_5();
            let overlay = if let Phase::Failed(error) = &self.view.phase {
                overlay
                    .child(
                        div()
                            .max_w(px(240.))
                            .rounded_lg()
                            .bg(rgba(0x000000c0))
                            .p_2()
                            .child(error.message.clone()),
                    )
                    .when(error.action.is_some(), |b| {
                        b.child(
                            Button::new("reconnect")
                                .label("Reconnect")
                                .on_click(cx.listener(|pane, _, _, cx| pane.connect(true, cx))),
                        )
                    })
            } else {
                overlay.child(Spinner::new())
            };
            return body
                .relative()
                .child(self.surface(window, cx))
                .child(overlay);
        }
        let body = body.p(px(24.)).gap(px(12.)).text_center();
        match &self.view.phase {
            Phase::Setup(status) => self.setup_view(body, status, cx),
            Phase::Failed(error) => body
                .child(icon(Icon::Monitor, 34.).text_color(cx.theme().muted_foreground))
                .child(muted(error.message.clone(), cx).max_w(px(380.)))
                .when_some(error.action, |b, label| {
                    b.child(
                        Button::new("retry")
                            .label(label)
                            .on_click(cx.listener(|pane, _, _, cx| pane.connect(true, cx))),
                    )
                }),
            _ => {
                let name = if self.view.name.is_empty() {
                    "host"
                } else {
                    &self.view.name
                };
                let label = if matches!(self.view.phase, Phase::Reconnecting) {
                    format!("Reconnecting to {name}…")
                } else if self.view.slow {
                    "Still connecting…".into()
                } else {
                    format!("Connecting to {name}…")
                };
                body.child(Spinner::new().small())
                    .child(label)
                    .when(self.view.slow, |b| b.child(muted(self.view.step, cx)))
            }
        }
    }
}
