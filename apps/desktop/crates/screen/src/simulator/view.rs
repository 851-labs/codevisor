use super::{Change, Device};
use crate::{
    ScreenEvent, ScreenPane,
    view::{item, menu_button, named_item, tool},
};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as Icon;

impl ScreenPane {
    pub(crate) fn simulator_view(&self, window: &Window, cx: &mut Context<Self>) -> Div {
        let body = column()
            .relative()
            .size_full()
            .min_h_0()
            .min_w_0()
            .items_center()
            .justify_center();
        let Some(list) = &self.sim.list else {
            let Some(error) = &self.sim.error else {
                return body.child(Spinner::new());
            };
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
        };
        let body = if let Some(device) = self.device() {
            let body = body.child(self.simulator_toolbar(device, cx));
            if let Some(controls) = self.device_controls() {
                body.child(self.video(window, cx))
                    .child(self.simulator_controls(controls, cx))
            } else {
                body.child(self.simulator_status(device, cx))
            }
        } else {
            body.child(
                column()
                    .size_full()
                    .items_center()
                    .justify_center()
                    .p(px(20.))
                    .child(self.chooser(cx)),
            )
        };
        body.when_some(self.sim.sheet.as_ref(), |b, sheet| {
            b.child(self.simulator_sheet(sheet, list, cx))
        })
    }

    fn simulator_toolbar(&self, d: &Device, cx: &mut Context<Self>) -> Div {
        row()
            .w_full()
            .px_2()
            .h(px(34.))
            .flex_shrink_0()
            .gap_1()
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .child(
                Button::new("devices")
                    .small()
                    .ghost()
                    .max_w(px(280.))
                    .min_w_0()
                    .tooltip("Choose a Simulator")
                    .accessibility_label(format!("Simulator, {}, {}", d.name, d.runtime.name))
                    .aria_expanded(self.menu == Some("Simulators"))
                    .child(
                        div()
                            .min_w_0()
                            .truncate()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(d.name.clone()),
                    )
                    .child(icon(Icon::ChevronDown, 11.).text_color(cx.theme().muted_foreground))
                    .on_click(cx.listener(|p, _, w, cx| p.picker(w, cx))),
            )
            .child(div().flex_1())
            .when(d.running() && self.activity().is_none(), |b| {
                b.child(tool(cx, "Device Settings", Icon::Settings2, |p, w, cx| {
                    w.focus(&p.focus, cx);
                    p.settings(cx)
                }))
            })
            .child(
                menu_button(cx, "More", Icon::Ellipsis)
                    .disabled(self.sim.pending.contains_key(&d.udid)),
            )
    }

    fn simulator_status(&self, d: &Device, cx: &mut Context<Self>) -> Div {
        let status = column()
            .flex_1()
            .p_4()
            .items_center()
            .text_center()
            .justify_center()
            .gap(px(14.))
            .child(icon(d.device_type.icon(), 72.).text_color(cx.theme().muted_foreground))
            .child(
                column()
                    .gap_1()
                    .items_center()
                    .child(
                        div()
                            .text_size(px(20.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(d.name.clone()),
                    )
                    .child(muted(format!("{} Simulator", d.runtime.name), cx)),
            );
        if d.state == "Shutdown" && self.activity().is_none() {
            return status.child(
                Button::new("start")
                    .primary()
                    .large()
                    .label("Start")
                    .on_click(cx.listener(|p, _, w, cx| {
                        w.focus(&p.focus, cx);
                        p.action(Change::Boot, cx);
                    })),
            );
        }
        let label = self
            .activity()
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{}…", d.state));
        let status = status.child(row().gap_2().child(Spinner::new().small()).child(label));
        if self.sim.awaiting_refresh.contains(&d.udid)
            && let Some(error) = &self.sim.error
        {
            return status.child(muted(error.clone(), cx)).child(
                Button::new("retry-status")
                    .label("Try Again")
                    .on_click(cx.listener(|p, _, _, cx| p.refresh(cx))),
            );
        }
        status
    }

    pub(crate) fn sim_menu(&self, mode: &str, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if mode == "Settings" {
            return self.settings_menu(cx);
        }
        let Some(d) = self.device() else {
            return Vec::new();
        };
        let mut items = Vec::new();
        if d.running() {
            items.push(item(cx, "Restart", |p, _, cx| {
                p.action(Change::Restart, cx)
            }));
            items.push(item(cx, "Shut Down", |p, _, cx| {
                p.action(Change::Shutdown, cx)
            }));
            items.push(item(cx, "Reconnect", |p, _, cx| p.connect(false, cx)));
            if self.view.live()
                && let Some(face) = &self.sim.face
                && !face.buttons.is_empty()
            {
                items.push(
                    muted("Hardware Buttons", cx)
                        .px_2()
                        .pt_2()
                        .into_any_element(),
                );
                for (index, b) in face.buttons.iter().enumerate() {
                    let name = b.name.clone();
                    let udid = d.udid.clone();
                    items.push(named_item(
                        cx,
                        format!("button-{index}").into(),
                        b.label.clone().into(),
                        move |p, w, cx| p.press_hardware(&udid, &name, w, cx),
                    ));
                }
            }
        } else if d.state == "Shutdown" {
            items.push(item(cx, "Start", |p, _, cx| p.action(Change::Boot, cx)));
        }
        items.push(
            div()
                .w_full()
                .h(px(1.))
                .bg(cx.theme().border)
                .into_any_element(),
        );
        for (title, delete) in [("Rename…", false), ("Delete…", true)] {
            let id = d.udid.clone();
            items.push(item(cx, title, move |p, w, cx| {
                p.edit_device(&id, delete, w, cx)
            }));
        }
        items.push(item(cx, "Close Simulator", |p, _, cx| {
            p.release(cx);
            p.disconnect(cx);
            cx.emit(ScreenEvent::Close);
        }));
        items
    }

    pub(crate) fn simulator_picker(&self, cx: &mut Context<Self>) -> Div {
        column()
            .absolute()
            .top(px(36.))
            .left(px(8.))
            .w(px(370.))
            .max_w_full()
            .max_h(relative(0.85))
            .child(self.chooser(cx))
    }
}
