use super::{Desk, Side, SidebarButton};
use crate::{
    appearance,
    controls::{keyboard_button, panel_icon, toolbar_control},
    desk::commands::{Command, shortcut},
    picker::shortcut_label,
};
use desktop_ui::{material, row};
use gpui::{
    App, BoxShadow, Context, Div, FocusHandle, FontWeight, KeyDownEvent, Keystroke, MouseButton,
    Orientation, Role, Stateful, Toggled, Window, prelude::*, px,
};
use gpui_component::{ActiveTheme, WindowExt, tooltip::Tooltip};
use gpui_kit_assets::IconName;

fn exposed(drawer: Option<Side>, command: Command) -> bool {
    match drawer {
        None => true,
        Some(Side::Sidebar) => matches!(command, Command::Bots | Command::Code),
        Some(Side::Inspector) => false,
    }
}

fn mode_key(stroke: &Keystroke) -> Option<Command> {
    if stroke.modifiers.modified() {
        return None;
    }
    match stroke.key.as_str() {
        "left" => Some(Command::Bots),
        "right" => Some(Command::Code),
        _ => None,
    }
}

impl Desk {
    pub(in crate::desk) fn sidebar_toggle(&self, cx: &Context<Self>) -> Stateful<Div> {
        self.panel_button(Side::Sidebar, cx)
    }

    pub(in crate::desk) fn inspector_toggle(&self, cx: &Context<Self>) -> Stateful<Div> {
        self.panel_button(Side::Inspector, cx)
    }

    fn panel_button(&self, side: Side, cx: &Context<Self>) -> Stateful<Div> {
        let (id, symbol, icon, command, docked) = match side {
            Side::Sidebar => (
                "sidebar-toggle",
                "sidebar.leading",
                IconName::PanelLeft,
                Command::ToggleSidebar,
                self.docked_sidebar(),
            ),
            Side::Inspector => (
                "inspector",
                "sidebar.trailing",
                IconName::PanelRight,
                Command::ToggleInspector,
                self.docked_inspector(),
            ),
        };
        let backdrop = if docked {
            cx.theme().sidebar
        } else {
            cx.theme().background
        };
        let label = side.action_title(self.panels.visible(side, &self.state));
        let button = toolbar_control(id, backdrop, cx).child(panel_icon(symbol, icon, cx));
        if !exposed(self.panels.drawer, command) {
            return button;
        }
        let button = keyboard_button(button.role(Role::Button).aria_label(label), cx);
        bind(button, command, label, cx)
    }

    pub(super) fn mode_picker(&self, scale: f32, cx: &Context<Self>) -> Stateful<Div> {
        let dimensions = desktop_ui::dimensions(cx);
        let dense = cfg!(target_os = "macos") && scale > 1.;
        let focus = self
            .sections
            .mode_focus
            .get_or_init(|| cx.focus_handle().tab_stop(true));
        let modes = Modes {
            selected: if self.bots.is_some() {
                Command::Bots
            } else {
                Command::Code
            },
            runner: self.client.is_runner(),
            focus: exposed(self.panels.drawer, Command::Code).then_some(focus),
            dense,
        };
        material::sliding_selection(row(), appearance::sidebar(cx), cx)
            .id("sidebar-mode")
            .when(modes.focus.is_some(), |group| {
                group
                    .role(Role::RadioGroup)
                    .aria_label("Sidebar Mode")
                    .aria_orientation(Orientation::Horizontal)
                    .on_key_down(cx.listener(Self::mode_key_down))
            })
            .w(px(dimensions.mode_width - 2.))
            .h(px(dimensions.panel_button - 2.))
            .m(px(1.))
            .children(modes.segments(cx, |button, command, title| {
                bind(button, command, title, cx)
            }))
    }

    pub(in crate::desk) fn mode_picker_focused(&self, window: &Window) -> bool {
        self.sections
            .mode_focus
            .get()
            .is_some_and(|focus| focus.is_focused(window))
    }

    fn mode_key_down(&mut self, event: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        if w.default_prevented() || w.has_active_dialog(cx) || !self.can_use_sidebar(cx) {
            return;
        }
        let Some(command) = mode_key(&event.keystroke) else {
            return;
        };
        self.activate_panel_command(command, w, cx);
        w.prevent_default();
        cx.stop_propagation();
    }

    fn activate_panel_command(&mut self, command: Command, w: &mut Window, cx: &mut Context<Self>) {
        if exposed(self.panels.drawer, command)
            && !w.has_active_prompt()
            && self.menu_state(cx).allows(command)
        {
            self.perform(command, w, cx);
        }
    }
}

struct Modes<'a> {
    selected: Command,
    runner: bool,
    dense: bool,
    focus: Option<&'a FocusHandle>,
}

impl Modes<'_> {
    fn segments(
        &self,
        cx: &App,
        bind: impl Fn(Stateful<Div>, Command, &'static str) -> Stateful<Div>,
    ) -> [Stateful<Div>; 2] {
        let dense = self.dense;
        let tint = material::label(cx);
        let op = if cx.theme().is_dark() { 0.108 } else { 0.08 };
        [("Bots", Command::Bots), ("Code", Command::Code)].map(|(label, command)| {
            let bots = command == Command::Bots;
            let selected = command == self.selected;
            let enabled = !self.runner || command.supported_on_runner();
            let inset = if dense { 0.5 } else { 0. };
            let face = row()
                .id("face")
                .size_full()
                .rounded_full()
                .justify_center()
                .pl(px(match (bots, dense) {
                    (true, true) => 2.5,
                    (true, false) => 1.5,
                    (false, _) => 0.5,
                }))
                .when(!dense, |d| d.pt(px(2.)))
                .text_color(tint)
                .when(selected, |d| {
                    d.bg(tint.opacity(op)).font_weight(FontWeight::MEDIUM)
                })
                .when(enabled, |d| {
                    d.group_hover(label, |s| {
                        s.bg(tint.opacity(if selected { op + 0.025 } else { 0.05 }))
                    })
                    .group_active(label, |s| s.bg(tint.opacity(op + 0.075)))
                })
                .child(label);
            let button = row()
                .id(label)
                .group(label)
                .flex_1()
                .h_full()
                .rounded_full()
                .py(px(4.))
                .pl(px(inset + if bots { 4. } else { 3. }))
                .pr(px(if bots { 3. } else { 4. }))
                .when_some(self.focus.filter(|_| selected), |d, focus| {
                    d.track_focus(focus).focus_visible(|style| {
                        style.shadow(vec![BoxShadow {
                            color: cx.theme().ring,
                            offset: Default::default(),
                            blur_radius: px(0.),
                            spread_radius: px(2.),
                            inset: true,
                        }])
                    })
                })
                .child(face);
            if self.focus.is_none() {
                return button;
            }
            let button = button
                .role(Role::RadioButton)
                .aria_label(label)
                .aria_toggled(if selected {
                    Toggled::True
                } else {
                    Toggled::False
                });
            if enabled {
                bind(button.cursor_pointer(), command, label)
            } else {
                button
                    .opacity(0.5)
                    .aria_description("Unavailable on Runner")
            }
        })
    }
}

fn bind(
    button: Stateful<Div>,
    command: Command,
    label: &'static str,
    cx: &Context<Desk>,
) -> Stateful<Div> {
    button
        .when_some(shortcut(&command, cx), |b, stroke| {
            b.aria_keyshortcuts(shortcut_label(&stroke, cx.platform_info().is_mac()))
        })
        .tooltip(move |w, cx| {
            Tooltip::new(label)
                .action(&command, Some("Desktop"))
                .build(w, cx)
        })
        .on_mouse_down(MouseButton::Left, |_, w, _| w.prevent_default())
        .on_sidebar_action(cx, move |this, event, w, cx| {
            if event.standard_click() {
                this.activate_panel_command(command, w, cx)
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_open_drawer_exposes_only_its_own_header_controls() {
        for command in [
            Command::Bots,
            Command::Code,
            Command::ToggleSidebar,
            Command::ToggleInspector,
        ] {
            assert!(exposed(None, command));
            assert!(!exposed(Some(Side::Inspector), command));
            assert_eq!(
                exposed(Some(Side::Sidebar), command),
                matches!(command, Command::Bots | Command::Code)
            );
        }
    }

    #[test]
    fn only_plain_horizontal_arrows_select_a_mode() {
        for (key, expected) in [
            ("left", Some(Command::Bots)),
            ("right", Some(Command::Code)),
            ("up", None),
            ("down", None),
            ("tab", None),
            ("enter", None),
            ("space", None),
            ("cmd-alt-left", None),
            ("ctrl-alt-right", None),
            ("shift-left", None),
            ("alt-right", None),
        ] {
            assert_eq!(mode_key(&Keystroke::parse(key).unwrap()), expected, "{key}");
        }
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod geometry;
