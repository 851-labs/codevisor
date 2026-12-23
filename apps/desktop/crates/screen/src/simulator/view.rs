use crate::{
    ScreenEvent, ScreenPane,
    session::Command,
    view::{item, menu_button, tool},
};
use anyhow::ensure;
use desktop_core::{checked, segment};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Sizable,
    button::{Button, ButtonVariants},
    input::Input,
    spinner::Spinner,
};
use gpui_kit_assets::IconName as Icon;
use serde_json::json;

impl ScreenPane {
    pub(crate) fn simulator_view(&self, _: &mut Window, cx: &mut Context<Self>) -> Div {
        let body = column()
            .size_full()
            .min_h_0()
            .items_center()
            .justify_center();
        if let Some(status) = &self.sim.busy {
            return body.gap_3().child(Spinner::new()).child(status.clone());
        }
        if self.sim.list.is_none() {
            if let Some(error) = &self.sim.error {
                return body
                    .text_center()
                    .p_4()
                    .gap_3()
                    .child(icon(Icon::Smartphone, 40.))
                    .child("Simulators Unavailable")
                    .child(muted(error.clone(), cx))
                    .child(
                        Button::new("retry-list")
                            .label("Try Again")
                            .on_click(cx.listener(|p, _, _, cx| p.refresh(cx))),
                    );
            }
            return body.child(Spinner::new());
        }
        if let Some(mode @ ("New Simulator" | "Rename Simulator")) = self.menu {
            return body.child(self.form(mode, cx));
        }
        if self.menu == Some("Manage Simulators") || self.device().is_none() {
            return body.child(self.chooser(cx));
        }
        let d = self.device().unwrap();
        let toolbar = row()
            .w_full()
            .px_2()
            .h(px(34.))
            .flex_shrink_0()
            .gap_1()
            .child(
                Button::new("devices")
                    .small()
                    .ghost()
                    .label(d.name.clone())
                    .icon(icon(Icon::ChevronDown, 12.))
                    .on_click(cx.listener(|p, _, w, cx| {
                        p.field("Search simulators", "", w, cx);
                        p.menu = Some("Manage Simulators");
                        cx.notify();
                    })),
            )
            .child(muted(d.runtime.name.clone(), cx).truncate())
            .child(div().flex_1())
            .when(d.running(), |b| {
                b.child(tool(cx, "Device Settings", Icon::Settings2, |p, _, cx| {
                    p.settings(cx)
                }))
            })
            .child(menu_button(cx, "More", Icon::Ellipsis));
        let body = body.child(toolbar);
        if !d.running() {
            return body.child(
                column()
                    .flex_1()
                    .items_center()
                    .justify_center()
                    .gap(px(14.))
                    .child(icon(Icon::Smartphone, 72.).text_color(cx.theme().muted_foreground))
                    .child(
                        div()
                            .text_size(px(18.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(d.name.clone()),
                    )
                    .child(muted(format!("{} Simulator", d.runtime.name), cx))
                    .when_else(
                        d.state == "Shutdown",
                        |b| {
                            b.child(
                                Button::new("start")
                                    .primary()
                                    .label("Start")
                                    .on_click(cx.listener(|p, _, _, cx| p.action("boot", cx))),
                            )
                        },
                        |b| {
                            b.child(Spinner::new().small())
                                .child(format!("{}…", d.state))
                        },
                    ),
            );
        }
        let family = d.device_type.product_family.as_str();
        let ready = self.view.live();
        let pill = |cx: &App| {
            row()
                .p_1()
                .rounded_full()
                .bg(cx.theme().popover)
                .border_1()
                .border_color(cx.theme().border)
                .shadow_sm()
        };
        let mut actions = pill(cx);
        let buttons: &[(&str, Icon, &str)] = match family {
            "Apple TV" => &[
                ("Back", Icon::ChevronLeft, "menu"),
                ("TV", Icon::Tv, "home"),
                ("Play/Pause", Icon::Play, "play-pause"),
            ],
            "iPhone" | "iPad" => &[
                ("Home", Icon::Grid3x3, "home"),
                ("Toggle Software Keyboard", Icon::Keyboard, "hid:12:184"),
            ],
            _ => &[("Home", Icon::Grid3x3, "home")],
        };
        for &(label, symbol, name) in buttons {
            actions = actions.child(
                tool(cx, label, symbol, move |p, _, cx| p.press(name, cx))
                    .disabled(!ready)
                    .w(px(34.))
                    .h(px(28.)),
            );
        }
        actions = actions.child(
            tool(cx, "Screenshot", Icon::Camera, |p, _, cx| p.screenshot(cx))
                .w(px(34.))
                .h(px(28.)),
        );
        let mut controls = row()
            .flex_shrink_0()
            .gap(px(10.))
            .pt(px(8.))
            .pb(px(12.))
            .child(actions);
        if self.view.device.can_rotate && family != "Apple TV" {
            controls = controls.child(
                pill(cx).child(
                    tool(cx, "Rotate Left", Icon::RotateCcw, |p, _, _| {
                        p.send(Command::Simulator(p.view.device.rotate(false)))
                    })
                    .disabled(!ready),
                ),
            );
        }
        for posture in &self.view.device.postures {
            let name = posture.clone();
            controls = controls.child(
                Button::new(SharedString::from(name.clone()))
                    .small()
                    .label(name.clone())
                    .selected(Some(posture) == self.view.device.posture.as_ref())
                    .on_click(cx.listener(move |p, _, _, _| {
                        p.send(Command::Simulator(json!({"posture":{"_0":name}})))
                    })),
            );
        }
        body.child(self.video(cx)).child(controls)
    }
    fn chooser(&self, cx: &mut Context<Self>) -> Div {
        let input = self.sim.field.as_ref().unwrap();
        let query = input.read(cx).value();
        let managing = self.menu == Some("Manage Simulators");
        let mut rows = column().min_h_0().id("simulator-list").overflow_y_scroll();
        let list = self.sim.list.as_ref().unwrap();
        let mut count = 0;
        for d in list.devices.iter().filter(|d| d.matches(&query)) {
            count += 1;
            let id = d.udid.clone();
            rows = rows.child(
                row()
                    .id(SharedString::from(id.clone()))
                    .cursor_pointer()
                    .gap_2()
                    .px_2()
                    .py_1()
                    .rounded_md()
                    .hover(|s| s.bg(cx.theme().accent))
                    .child(icon(Icon::Smartphone, 14.))
                    .child(div().truncate().child(d.name.clone()))
                    .child(
                        muted(
                            format!(
                                "{}{}",
                                d.runtime.name,
                                if d.running() { " · Running" } else { "" }
                            ),
                            cx,
                        )
                        .truncate(),
                    )
                    .on_click(cx.listener(move |p, _, _, cx| p.choose(Some(id.clone()), cx))),
            );
        }
        if count == 0 {
            rows = rows.child(
                muted(
                    if list.devices.is_empty() {
                        "No simulators"
                    } else {
                        "No matching simulators"
                    },
                    cx,
                )
                .p_4()
                .text_center(),
            );
        }
        let mut card = column()
            .w_full()
            .max_w(px(480.))
            .max_h(px(480.))
            .min_h_0()
            .p_2()
            .gap_2()
            .rounded(px(18.))
            .bg(cx.theme().popover)
            .border_1()
            .border_color(cx.theme().border)
            .shadow_lg();
        if managing {
            card = card.child(
                div()
                    .p_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("Manage Simulators"),
            );
        }
        card.child(Input::new(input).small()).child(rows).child(
            row()
                .border_t_1()
                .border_color(cx.theme().border)
                .pt_1()
                .child(
                    Button::new("manage")
                        .ghost()
                        .small()
                        .label(if managing {
                            "New Simulator…"
                        } else {
                            "Manage Simulators…"
                        })
                        .on_click(cx.listener(move |p, _, w, cx| {
                            if managing {
                                let kind = p
                                    .device()
                                    .map(|d| d.device_type.identifier.clone())
                                    .or_else(|| {
                                        p.sim
                                            .list
                                            .as_ref()?
                                            .device_types
                                            .first()
                                            .map(|k| k.identifier.clone())
                                    })
                                    .unwrap_or_default();
                                p.select_kind(kind);
                                p.field("Name", "", w, cx);
                                p.menu = Some("New Simulator");
                            } else {
                                p.menu = Some("Manage Simulators");
                            }
                            cx.notify();
                        })),
                )
                .child(div().flex_1())
                .when(managing, |r| {
                    r.child(
                        Button::new("done")
                            .small()
                            .label("Done")
                            .on_click(cx.listener(|p, _, _, cx| {
                                p.menu = None;
                                cx.notify();
                            })),
                    )
                }),
        )
    }
    fn select_kind(&mut self, kind: String) {
        self.sim.runtime = self
            .sim
            .list
            .as_ref()
            .and_then(|l| {
                l.runtimes
                    .iter()
                    .rev()
                    .find(|r| r.device_type_identifiers.contains(&kind))
            })
            .map(|r| r.identifier.clone())
            .unwrap_or_default();
        self.sim.kind = kind;
    }

    fn form(&self, mode: &'static str, cx: &mut Context<Self>) -> Div {
        let field = self.sim.field.as_ref().unwrap();
        let name = field.read(cx).value().trim().to_owned();
        let creating = mode == "New Simulator";
        let mut card = column()
            .w_full()
            .max_w(px(410.))
            .max_h(relative(0.95))
            .p_4()
            .gap_2()
            .rounded_xl()
            .border_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().popover)
            .child(mode)
            .child(Input::new(field).small());
        if creating {
            let list = self.sim.list.as_ref().unwrap();
            let mut choices = column()
                .max_h(px(200.))
                .min_h_0()
                .id("types")
                .overflow_y_scroll();
            for kind in &list.device_types {
                let id = kind.identifier.clone();
                if !list
                    .runtimes
                    .iter()
                    .any(|r| r.device_type_identifiers.contains(&id))
                {
                    continue;
                }
                let label = format!(
                    "{}{}",
                    if self.sim.kind == id { "✓ " } else { "" },
                    kind.name
                );
                choices = choices.child(item(cx, label, move |p, _, _| {
                    p.select_kind(id.clone());
                    p.menu = Some(mode);
                }));
            }
            card = card
                .child(muted("Device", cx))
                .child(choices)
                .child(muted("OS Version", cx));
            for rt in list
                .runtimes
                .iter()
                .filter(|r| r.device_type_identifiers.contains(&self.sim.kind))
            {
                let id = rt.identifier.clone();
                card = card.child(item(
                    cx,
                    format!(
                        "{}{}",
                        if self.sim.runtime == id { "✓ " } else { "" },
                        rt.name
                    ),
                    move |p, _, _| {
                        p.sim.runtime = id.clone();
                        p.menu = Some(mode);
                    },
                ));
            }
        }
        let cancel = Button::new("cancel")
            .small()
            .label("Cancel")
            .on_click(cx.listener(|p, _, w, cx| {
                p.menu = None;
                p.field("Search simulators", "", w, cx);
                cx.notify();
            }));
        let save = Button::new("save")
            .small()
            .primary()
            .disabled(if creating {
                self.sim.runtime.is_empty()
            } else {
                name.is_empty()
            })
            .label(if creating { "Create" } else { "Rename" })
            .on_click(cx.listener(move |p, _, w, cx| {
                p.field("Search simulators", "", w, cx);
                if creating {
                    let default = p
                        .sim
                        .list
                        .as_ref()
                        .and_then(|l| l.device_types.iter().find(|k| k.identifier == p.sim.kind))
                        .map_or("Simulator", |k| &k.name);
                    let body = json!({
                        "name":if name.is_empty(){default}else{&name},
                        "deviceTypeIdentifier":p.sim.kind,
                        "runtimeIdentifier":p.sim.runtime
                    });
                    p.perform("/v1/simulators/devices", body, "Creating…", cx);
                } else {
                    let body = json!({"udid":p.preferred,"name":name});
                    p.perform("/v1/simulators/devices/rename", body, "Renaming…", cx);
                }
            }));
        card.child(row().justify_end().gap_2().child(cancel).child(save))
    }

    pub(crate) fn sim_menu(&self, mode: &str, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut items = vec![];
        let Some(d) = self.device() else { return items };
        if mode == "Delete" {
            return vec![
                muted(
                    format!(
                        "Delete {}? Its apps and data are removed from the Mac.",
                        d.name
                    ),
                    cx,
                )
                .p_2()
                .into_any_element(),
                item(cx, "Cancel", |_, _, _| {}),
                item(cx, "Delete Simulator", |p, _, cx| p.action("delete", cx)),
            ];
        }
        if mode == "Settings" {
            return self.settings_menu(cx);
        }
        if d.running() {
            items.push(item(cx, "Restart", |p, _, cx| p.action("restart", cx)));
            items.push(item(cx, "Shut Down", |p, _, cx| p.action("shutdown", cx)));
            items.push(item(cx, "Reconnect", |p, _, cx| p.connect(false, cx)));
        } else if d.state == "Shutdown" {
            items.push(item(cx, "Start", |p, _, cx| p.action("boot", cx)));
        }
        items.push(item(cx, "Rename…", |p, w, cx| {
            let name = p.title.clone();
            p.field("Name", &name, w, cx);
            p.menu = Some("Rename Simulator");
        }));
        items.push(item(cx, "Delete…", |p, _, _| p.menu = Some("Delete")));
        items.push(item(cx, "Close Simulator", |p, _, cx| {
            p.disconnect(cx);
            cx.emit(ScreenEvent::Close);
        }));
        items
    }

    pub(crate) fn screenshot(&self, cx: &mut Context<Self>) {
        let Some(id) = &self.preferred else { return };
        let client = self.client.clone();
        let path = format!("/v1/simulators/screenshot?udid={}", segment(id));
        let save =
            cx.prompt_for_new_path(std::path::Path::new("."), Some("Simulator Screenshot.png"));
        cx.spawn(async move |weak, cx| {
            let Ok(Ok(Some(file))) = save.await else {
                return;
            };
            let result = desktop_core::background(async move {
                let response =
                    checked(client.request(reqwest::Method::GET, &path)?.send().await?).await?;
                let bytes = response.bytes().await?;
                ensure!(
                    bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                    "The simulator returned no PNG."
                );
                tokio::fs::write(&file, bytes).await?;
                Ok(file)
            })
            .await;
            let _ = weak.update(cx, |p, cx| match result {
                Ok(path) => cx.reveal_path(&path),
                Err(e) => {
                    p.alert = Some(e.to_string());
                    cx.notify();
                }
            });
        })
        .detach();
    }
}
