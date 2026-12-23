use crate::{
    ScreenEvent, ScreenPane,
    clipboard::ClipboardAction,
    input::{Input, Key},
    session::{Access, Command, Phase},
};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Sizable,
    button::{Button, ButtonVariants},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as Icon;

impl Render for ScreenPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut root = column()
            .relative()
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .text_size(px(13.));
        if self.simulator {
            root = root.child(self.simulator_view(window, cx));
        } else {
            if self.view.live() {
                root = root.child(self.toolbar(cx));
            }
            if let Access::Denied(reason) = &self.view.access {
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
                                    w.focus(&p.focus, cx);
                                    p.send(Command::Control(true));
                                })),
                        ),
                );
            }
            if let Some(id) = &self.view.switching {
                let name = self
                    .view
                    .displays
                    .iter()
                    .find(|d| &d.id == id)
                    .map_or("display", |d| &d.name);
                root = root.child(muted(format!("Switching to {name}…"), cx).px_3().py_1());
            } else if let Some(message) = &self.view.notice {
                root = root.child(muted(message.clone(), cx).px_3().py_1());
            }
            root = root.child(self.video(cx));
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
        if let Some(menu) = self.menu.filter(|m| {
            !matches!(
                *m,
                "New Simulator" | "Rename Simulator" | "Manage Simulators"
            )
        }) {
            let items = if self.simulator {
                self.sim_menu(menu, cx)
            } else {
                self.desktop_menu(menu, cx)
            };
            root = root
                .child(div().absolute().inset_0().occlude().on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|p, _, _, cx| {
                        p.menu = None;
                        cx.stop_propagation();
                        cx.notify();
                    }),
                ))
                .child(
                    column()
                        .absolute()
                        .right(px(8.))
                        .top(px(36.))
                        .max_h(relative(0.8))
                        .w(px(264.))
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
                                .id("screen-menu")
                                .overflow_y_scroll()
                                .children(items),
                        ),
                );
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
    tool(cx, label, symbol, move |pane, _, cx| {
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
    pub(super) fn video(&self, cx: &mut Context<Self>) -> Div {
        let body = column()
            .flex_1()
            .min_h_0()
            .size_full()
            .items_center()
            .justify_center()
            .overflow_hidden();
        if let Some(picture) = &self.view.picture {
            return body
                .when(self.simulator, |b| b.px(px(16.)).pt(px(16.)).pb(px(6.)))
                .child(self.surface(picture.clone(), cx));
        }
        let body = body.p(px(24.)).gap(px(12.)).text_center();
        match &self.view.phase {
            Phase::Failed(error) => body
                .child(
                    icon(
                        if self.simulator {
                            Icon::Smartphone
                        } else {
                            Icon::Monitor
                        },
                        34.,
                    )
                    .text_color(cx.theme().muted_foreground),
                )
                .child(muted(error.message.clone(), cx).max_w(px(380.)))
                .when_some(error.action, |b, label| {
                    b.child(
                        Button::new("retry")
                            .label(label)
                            .on_click(cx.listener(|pane, _, _, cx| pane.connect(true, cx))),
                    )
                }),
            _ => {
                let name = if self.simulator {
                    self.title.as_str()
                } else if self.view.name.is_empty() {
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
    fn toolbar(&self, cx: &mut Context<Self>) -> Div {
        let mut bar = row()
            .h(px(34.))
            .px_2()
            .gap_1()
            .flex_shrink_0()
            .border_b_1()
            .border_color(cx.theme().border)
            .child(
                tool(cx, "View only", Icon::Eye, |p, _, cx| {
                    p.release(cx);
                    p.control = false;
                    cx.notify();
                })
                .selected(!self.control),
            )
            .child(
                tool(
                    cx,
                    "Control · Ctrl–Alt–Esc to release",
                    Icon::MousePointer2,
                    |p, w, cx| {
                        p.control = true;
                        w.focus(&p.focus, cx);
                        p.send(Command::Control(true));
                        cx.notify();
                    },
                )
                .selected(self.control),
            );
        if self.view.provider == "v2" {
            for (label, symbol, mac) in [
                ("Apps", Icon::Grid3x3, 131),
                ("Mission Control", Icon::PanelsTopLeft, 160),
                ("Show Desktop", Icon::Monitor, 103),
            ] {
                bar = bar.child(
                    tool(cx, label, symbol, move |p, _, _| {
                        for down in [true, false] {
                            p.send(Command::Input(Input::Key(
                                Key {
                                    mac,
                                    hid: 0,
                                    sym: 0,
                                },
                                down,
                                false,
                                0,
                            )));
                        }
                    })
                    .disabled(self.view.access != Access::Granted),
                );
            }
        }
        bar = bar.child(div().flex_1());
        if self.view.displays.len() + self.view.unavailable.len() > 1 {
            bar = bar.child(
                menu_button(cx, "Display", Icon::ChevronDown).label(
                    self.view
                        .display()
                        .map_or("Display", |d| &d.name)
                        .to_owned(),
                ),
            );
        }
        bar.child(menu_button(cx, "Clipboard", Icon::Clipboard))
            .child(menu_button(cx, "Connection Details", Icon::Info))
            .child(menu_button(cx, "Screen Settings", Icon::Settings))
    }
    fn desktop_menu(&self, menu: &str, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut items = vec![];
        match menu {
            "Display" => {
                for display in self.view.displays.iter() {
                    let id = display.id.clone();
                    let check = if self.view.selected.as_ref() == Some(&id) {
                        "✓ "
                    } else {
                        ""
                    };
                    items.push(named_item(
                        cx,
                        id.clone().into(),
                        format!("{check}{}", display.name).into(),
                        move |p, _, cx| p.choose(Some(id.clone()), cx),
                    ));
                }
                for d in self.view.unavailable.iter() {
                    items.push(
                        muted(format!("{}: {}", d.name, d.problem), cx)
                            .p_2()
                            .into_any_element(),
                    );
                }
            }
            "Clipboard" if self.view.access != Access::Granted => items.push(
                muted("Request control to use the clipboard.", cx)
                    .p_2()
                    .into_any_element(),
            ),
            "Clipboard" if self.view.clipboard_busy => items.push(
                muted("Transferring clipboard…", cx)
                    .p_2()
                    .into_any_element(),
            ),
            "Clipboard" => {
                items.push(item(cx, "Send Clipboard", |p, _, cx| {
                    let read = cx.read_from_clipboard_async();
                    let Some(tx) = p.link.as_ref().map(|l| l.tx.clone()) else {
                        return;
                    };
                    cx.spawn(async move |weak, cx| {
                        if let Ok(Some(clip)) = read.await
                            && clip
                                .entries
                                .iter()
                                .all(|entry| matches!(entry, ClipboardEntry::String(_)))
                            && let Some(text) = clip.text()
                            && text.len() <= crate::clipboard::LIMIT
                        {
                            let _ = tx
                                .send(Command::Clipboard(ClipboardAction::Send(text)))
                                .await;
                        } else {
                            let _ = weak.update(cx, |p, cx| {
                                p.alert = Some("Choose plain text of 64 KiB or less.".into());
                                cx.notify();
                            });
                        }
                    })
                    .detach();
                }));
                items.push(item(cx, "Get Clipboard", |p, _, _| {
                    p.send(Command::Clipboard(ClipboardAction::Get))
                }));
            }
            "Connection Details" => {
                let resolution = self
                    .view
                    .picture
                    .as_ref()
                    .map(|p| format!("{} × {}", p.width, p.height))
                    .unwrap_or_default();
                for line in [
                    &self.view.name,
                    &format!("{} · {resolution}", self.view.provider),
                    &self.view.details,
                ] {
                    if !line.is_empty() {
                        items.push(muted(line.clone(), cx).p_2().into_any_element());
                    }
                }
            }
            _ => {
                if self.view.resizable {
                    items.push(item(
                        cx,
                        if self.dynamic {
                            "✓ Dynamic Resolution"
                        } else {
                            "Dynamic Resolution"
                        },
                        |p, _, _| {
                            p.dynamic = !p.dynamic;
                            p.last_size = None;
                            p.resize = None;
                            if !p.dynamic {
                                p.send(Command::Resize(None));
                            }
                        },
                    ));
                }
                if let Some(d) = self.view.display() {
                    for &scale in &d.scales {
                        items.push(item(
                            cx,
                            format!("Desktop Scale · {scale}×"),
                            move |p, _, _| p.send(Command::Scale(scale)),
                        ));
                    }
                }
                items.push(item(cx, "Reconnect", |p, _, cx| p.connect(false, cx)));
                items.push(item(cx, "Close Screen Sharing", |p, _, cx| {
                    p.disconnect(cx);
                    cx.emit(ScreenEvent::Close);
                }));
            }
        }
        items
    }
}
