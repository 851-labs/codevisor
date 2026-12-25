mod clipboard;
mod details;
mod settings;
use crate::{
    ScreenPane,
    input::{Input, Key},
    view::{menu_button, named_item, tool},
};
pub(crate) use clipboard::SharedClipboard;
use desktop_ui::{muted, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Selectable};
use gpui_kit_assets::IconName as Icon;
pub(crate) use settings::Draft;

impl ScreenPane {
    pub(crate) fn toolbar(&self, cx: &mut Context<Self>) -> Div {
        let switch = row()
            .rounded_md()
            .bg(cx.theme().muted)
            .p(px(2.))
            .child(
                tool(cx, "View only", Icon::Binoculars, |p, _, cx| {
                    p.release(cx);
                    p.set_control(false);
                })
                .selected(!self.control),
            )
            .child(
                tool(
                    cx,
                    "Control the remote desktop · Ctrl–Alt–Esc to release",
                    Icon::MousePointerClick,
                    |p, w, cx| {
                        p.take_control(w, cx);
                    },
                )
                .selected(self.control),
            );
        let mut bar = row()
            .on_mouse_down(MouseButton::Left, |_, w, _| w.prevent_default())
            .h(px(36.))
            .px_2()
            .gap_1()
            .flex_shrink_0()
            .border_b_1()
            .border_color(cx.theme().border)
            .child(switch);
        if self.view.provider == "v2" {
            for (name, symbol, code) in [
                ("Apps", Icon::Grid3x3, 131),
                ("Mission Control", Icon::PanelsTopLeft, 160),
                ("Show Desktop", Icon::Monitor, 103),
            ] {
                bar = bar.child(tool(cx, name, symbol, move |p, w, cx| {
                    p.take_control(w, cx);
                    let key = Key {
                        mac: code,
                        hid: 0,
                        sym: 0,
                    };
                    for down in [true, false] {
                        p.input(Input::Key(key, down, false, 0));
                    }
                }));
            }
        }
        bar = bar.child(div().flex_1());
        if !self.view.displays.is_empty()
            && self.view.displays.len() + self.view.unavailable.len() > 1
        {
            let display = self
                .view
                .displays
                .iter()
                .find(|d| self.view.picked() == Some(d.id.as_str()))
                .or_else(|| self.view.displays.first());
            bar = bar.child(
                menu_button(cx, "Display", Icon::ChevronDown)
                    .tooltip("Switch to another display of this machine")
                    .min_w_0()
                    .max_w(px(190.))
                    .child(
                        div()
                            .truncate()
                            .child(display.map_or("Display", |d| &d.name).to_owned()),
                    ),
            );
        }
        bar.child(self.clipboard_button(cx))
            .child(menu_button(cx, "Connection Details", Icon::Info))
            .child(tool(cx, "Machine Settings", Icon::Settings, |p, w, cx| {
                p.edit_settings(w, cx)
            }))
    }

    fn set_control(&mut self, enabled: bool) {
        if self.control != enabled {
            self.control = enabled;
            self.remember(crate::preferences::Change::ViewOnly(!enabled));
        }
    }

    pub(crate) fn take_control(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.set_control(true);
        w.focus(&self.focus, cx);
        self.request_control(cx);
        cx.notify();
    }

    pub(crate) fn desktop_menu(
        &self,
        menu: &str,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let mut items = vec![];
        match menu {
            "Display" => {
                for display in self.view.displays.iter() {
                    let id = display.id.clone();
                    let check = self.view.picked() == Some(id.as_str());
                    items.push(named_item(
                        cx,
                        id.clone().into(),
                        format!("{}{}", if check { "✓ " } else { "" }, display.name).into(),
                        move |p, _, cx| {
                            if !check {
                                p.choose(Some(id.clone()), cx)
                            }
                        },
                    ));
                }
                if !self.view.unavailable.is_empty() {
                    items.push(muted("Not Available", cx).px_2().pt_2().into_any_element());
                    for d in self.view.unavailable.iter() {
                        items.push(
                            muted(format!("{} · {}", d.name, d.problem), cx)
                                .px_2()
                                .py_1()
                                .into_any_element(),
                        );
                    }
                }
            }
            "Clipboard" => return self.clipboard_menu(window, cx),
            "Share Clipboard" => return self.review_clipboard(cx),
            "Connection Details" => items.push(self.details(cx).into_any_element()),
            _ => {}
        }
        items
    }
}
