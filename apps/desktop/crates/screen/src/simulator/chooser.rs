use super::{Change, Device, Sheet};
use crate::ScreenPane;
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    input::{Input, InputEvent, InputState},
};
use gpui_kit_assets::IconName as Icon;

impl ScreenPane {
    pub(crate) fn init_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search simulators"));
        cx.subscribe_in(
            &search,
            window,
            |pane, field, event, window, cx| match event {
                InputEvent::Change => {
                    let index = if field.read(cx).value().is_empty() {
                        pane.selection_index(cx)
                    } else {
                        0
                    };
                    pane.highlight(index, cx);
                }
                InputEvent::PressEnter { .. } if !field.read(cx).is_composing() => {
                    if let Some(device) = pane.matches(cx).get(pane.sim.cursor) {
                        pane.select_simulator(device.udid.clone(), window, cx);
                    }
                }
                _ => {}
            },
        )
        .detach();
        self.sim.search = Some(search);
    }

    fn matches(&self, cx: &App) -> Vec<&Device> {
        let Some(list) = &self.sim.list else {
            return Vec::new();
        };
        let Some(field) = &self.sim.search else {
            return Vec::new();
        };
        let query = field.read(cx).value();
        list.devices.iter().filter(|d| d.matches(&query)).collect()
    }

    fn selection_index(&self, cx: &App) -> usize {
        self.matches(cx)
            .iter()
            .position(|d| Some(&d.udid) == self.preferred.as_ref())
            .unwrap_or_default()
    }

    fn highlight(&mut self, index: usize, cx: &mut Context<Self>) {
        self.sim.cursor = index;
        self.sim.scroll.scroll_to_item(index);
        cx.notify();
    }

    pub(crate) fn simulator_input(&self) -> Option<&Entity<InputState>> {
        if let Some(sheet) = &self.sim.sheet {
            return sheet.field();
        }
        if self.device().is_none() || self.menu == Some("Simulators") {
            return self.sim.search.as_ref();
        }
        None
    }

    pub(super) fn picker(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = Some("Simulators");
        if let Some(input) = &self.sim.search {
            input.update(cx, |field, cx| {
                field.set_value("", window, cx);
                field.focus(window, cx);
            });
        }
        self.highlight(self.selection_index(cx), cx);
    }

    fn select_simulator(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        self.choose(Some(id), cx);
        window.focus(&self.focus, cx);
    }

    pub(crate) fn simulator_keys(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.simulator
            || !self.visible
            || self
                .simulator_input()
                .is_some_and(|f| f.read(cx).is_composing())
        {
            return;
        }
        let key = event.keystroke.key.as_str();
        if key == "escape" && self.menu.is_some() {
            self.menu = None;
            window.focus(&self.focus, cx);
        } else if self.sim.sheet.is_some() {
            match key {
                "escape" => self.dismiss_sheet(window, cx),
                "enter" if matches!(self.sim.sheet, Some(Sheet::Manager)) => {
                    self.dismiss_sheet(window, cx)
                }
                _ => return,
            }
        } else if self.simulator_input().is_some() {
            let count = self.matches(cx).len();
            let cursor = self.sim.cursor;
            match key {
                "up" if count > 0 => self.highlight(
                    cursor.checked_sub(1).unwrap_or(count - 1).min(count - 1),
                    cx,
                ),
                "down" if count > 0 => self.highlight((cursor + 1) % count, cx),
                "escape" => {
                    if let Some(field) = &self.sim.search {
                        field.update(cx, |field, cx| field.set_value("", window, cx));
                    }
                }
                _ => return,
            }
        } else if key == "enter"
            && self.menu.is_none()
            && self.activity().is_none()
            && self.device().is_some_and(|d| d.state == "Shutdown")
        {
            self.action(Change::Boot, cx);
        } else {
            return;
        }
        cx.stop_propagation();
        window.prevent_default();
        cx.notify();
    }

    pub(super) fn chooser(&self, cx: &mut Context<Self>) -> Div {
        let Some(field) = &self.sim.search else {
            return div();
        };
        let matches = self.matches(cx);
        let mut rows = column()
            .min_h_0()
            .id("simulator-list")
            .overflow_y_scroll()
            .track_scroll(&self.sim.scroll);
        for (index, d) in matches.iter().enumerate() {
            let id = d.udid.clone();
            let selected = self.preferred.as_ref() == Some(&id);
            let detail = d.description(self.sim.pending.get(&id).map(Change::status));
            rows = rows.child(
                row()
                    .id(SharedString::from(id.clone()))
                    .cursor_pointer()
                    .gap(px(6.))
                    .px_2()
                    .h(px(30.))
                    .flex_shrink_0()
                    .rounded_md()
                    .when(self.sim.cursor == index, |r| r.bg(cx.theme().accent))
                    .hover(|r| r.bg(cx.theme().accent))
                    .child(icon(d.device_type.icon(), 14.))
                    .child(div().min_w_0().truncate().child(d.name.clone()))
                    .child(muted(detail, cx).min_w_0().truncate())
                    .when(selected, |r| {
                        r.child(div().flex_1()).child(icon(Icon::Check, 14.))
                    })
                    .on_mouse_down(MouseButton::Left, |_, w, _| w.prevent_default())
                    .on_click(
                        cx.listener(move |p, _, w, cx| p.select_simulator(id.clone(), w, cx)),
                    ),
            );
        }
        if matches.is_empty() {
            let empty = self.sim.list.as_ref().is_none_or(|l| l.devices.is_empty());
            rows = rows.child(
                muted(
                    if empty {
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
        column()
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
            .shadow_lg()
            .occlude()
            .child(
                Input::new(field)
                    .prefix(icon(Icon::Search, 14.))
                    .cleanable(true)
                    .small(),
            )
            .child(rows)
            .child(
                row()
                    .border_t_1()
                    .border_color(cx.theme().border)
                    .pt_1()
                    .child(
                        Button::new("manage")
                            .ghost()
                            .small()
                            .label("Manage Simulators…")
                            .tooltip("Add, Rename and Delete Simulators")
                            .on_click(cx.listener(|p, _, w, cx| p.manage(w, cx))),
                    ),
            )
    }
}
