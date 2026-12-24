use super::{SimulatorCommand, SimulatorCommandItem, commands::DeviceControls};
use crate::ScreenPane;
use desktop_ui::{icon, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    kbd::Kbd,
    menu::{ContextMenuExt, PopupMenuItem},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as Icon;

impl ScreenPane {
    pub(super) fn simulator_controls(
        &self,
        controls: DeviceControls,
        cx: &mut Context<Self>,
    ) -> Div {
        let bar = row()
            .flex_shrink_0()
            .gap(px(10.))
            .pt(px(8.))
            .pb(px(12.))
            .justify_center()
            .flex_wrap()
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .child(self.primary_controls(controls, cx));
        let state = &self.view.device;
        let mut positions = pill(cx);
        if let (Some(left), Some(right)) = (
            controls.item(SimulatorCommand::RotateLeft),
            controls.item(SimulatorCommand::RotateRight),
        ) {
            positions = positions.child(self.rotate_button(left, right, cx));
            if state.postures.is_empty() {
                positions = positions.px_0();
            } else {
                positions =
                    positions.child(div().w(px(1.)).h(px(18.)).mx(px(4.)).bg(cx.theme().border));
            }
        } else if state.postures.is_empty() {
            return bar;
        }
        for posture in &state.postures {
            let name = posture.clone();
            let selected = state.posture.as_ref() == Some(posture);
            let label = match posture.as_str() {
                "closed" => "Closed",
                "book" => "Book",
                "open" => "Open",
                _ => posture,
            };
            positions = positions.child(
                cell(
                    SharedString::from(name.clone()),
                    label.to_owned(),
                    controls.live,
                    glyph(posture, selected, cx),
                    cx,
                )
                .aria_selected(selected)
                .on_click(cx.listener(move |p, _, w, cx| {
                    w.focus(&p.focus, cx);
                    p.posture(&name);
                })),
            );
        }
        bar.child(positions)
    }

    fn primary_controls(&self, controls: DeviceControls, cx: &mut Context<Self>) -> Div {
        use SimulatorCommand::*;
        let mut actions = pill(cx);
        if controls.tv {
            actions = actions.child(tv_button(
                "menu",
                "Back",
                controls.live,
                icon(Icon::ChevronLeft, 14.),
                cx,
            ));
        }
        for command in [Home, ToggleSoftwareKeyboard, SaveScreenshot] {
            let Some(item) = controls.item(command) else {
                continue;
            };
            let keys = Kbd::format(item.shortcut.inner());
            let label = if command == SaveScreenshot {
                "Screenshot"
            } else {
                item.title
            };
            actions = actions.child(command_button(
                &item,
                format!("{label} ({keys})"),
                command == SaveScreenshot && self.sim.capturing,
                cx,
            ));
            if command == Home && controls.tv {
                let symbol = row()
                    .child(icon(Icon::Play, 10.))
                    .child(icon(Icon::Pause, 10.));
                actions = actions.child(tv_button(
                    "play-pause",
                    "Play/Pause",
                    controls.live,
                    symbol,
                    cx,
                ));
            }
        }
        actions
    }

    fn rotate_button(
        &self,
        left: SimulatorCommandItem,
        right: SimulatorCommandItem,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let weak = cx.weak_entity();
        let focus = self.focus.clone();
        let target = self.preferred.clone();
        let label = format!(
            "Rotate ({} {})",
            Kbd::format(left.shortcut.inner()),
            Kbd::format(right.shortcut.inner())
        );
        command_button(&left, label, false, cx).context_menu(move |menu, _, _| {
            let mut menu = menu.action_context(focus.clone());
            for item in [&left, &right] {
                let command = item.command;
                let weak = weak.clone();
                let target = target.clone();
                menu = menu.item(
                    PopupMenuItem::new(item.title)
                        .icon(item.icon)
                        .disabled(!item.enabled)
                        .action(Box::new(command))
                        .on_click(move |_, _, cx| {
                            let _ = weak.update(cx, |pane, cx| {
                                if pane.preferred == target {
                                    pane.perform_simulator_command(command, cx);
                                }
                            });
                        }),
                );
            }
            menu
        })
    }
}

fn command_button(
    item: &SimulatorCommandItem,
    label: String,
    loading: bool,
    cx: &mut Context<ScreenPane>,
) -> Button {
    let command = item.command;
    let symbol = if loading {
        Spinner::new().small().into_any_element()
    } else {
        icon(item.icon, 14.).into_any_element()
    };
    cell(item.title, label, item.enabled, symbol, cx)
        .accessibility_label(item.title)
        .on_click(cx.listener(move |pane, _, window, cx| {
            window.focus(&pane.focus, cx);
            pane.perform_simulator_command(command, cx);
        }))
}

fn tv_button(
    name: &'static str,
    label: &'static str,
    live: bool,
    symbol: impl IntoElement,
    cx: &mut Context<ScreenPane>,
) -> Button {
    cell(name, label, live, symbol, cx).on_click(cx.listener(move |pane, _, window, cx| {
        if pane
            .device_controls()
            .is_some_and(|controls| controls.tv && controls.live)
        {
            window.focus(&pane.focus, cx);
            pane.press(name, cx);
        }
    }))
}

fn pill(cx: &App) -> Div {
    row()
        .h(px(36.))
        .px(px(1.))
        .rounded_full()
        .bg(cx.theme().popover)
        .border_1()
        .border_color(cx.theme().border)
        .shadow_sm()
}

fn cell(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    enabled: bool,
    symbol: impl IntoElement,
    cx: &App,
) -> Button {
    let face = row()
        .size(px(28.))
        .flex_none()
        .justify_center()
        .rounded_full()
        .when(enabled, |face| {
            face.group_hover("simulator-action", |s| {
                s.bg(cx.theme().foreground.opacity(0.10))
            })
        })
        .child(symbol);
    Button::new(id)
        .small()
        .group("simulator-action")
        .custom(ButtonCustomVariant::new(cx))
        .rounded(px(18.))
        .w(px(34.))
        .h(px(36.))
        .p_0()
        .disabled(!enabled)
        .tooltip(label)
        .child(face)
}

fn glyph(posture: &str, selected: bool, cx: &App) -> impl IntoElement + use<> {
    let closed = posture == "closed";
    let book = posture == "book";
    let tint = if selected {
        cx.theme().primary
    } else {
        cx.theme().foreground
    };
    let (width, height) = if closed { (12., 16.) } else { (20., 15.) };
    canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            let rect = bounds.inset(px(0.75));
            let outline = |mut path: PathBuilder| {
                let radius = px(if closed {
                    2.94
                } else if book {
                    2.22
                } else {
                    2.96
                });
                let left = if closed { px(0.) } else { radius };
                let (tl, tr, br, bl) = (
                    rect.origin,
                    rect.top_right(),
                    rect.bottom_right(),
                    rect.bottom_left(),
                );
                let x = point(px(1.), px(0.));
                let y = point(px(0.), px(1.));
                path.move_to(tl + x * f32::from(left));
                if book {
                    path.line_to(point(rect.center().x, rect.top() + px(1.35)));
                }
                path.line_to(tr - x * f32::from(radius));
                path.curve_to(tr + y * f32::from(radius), tr);
                path.line_to(br - y * f32::from(radius));
                path.curve_to(br - x * f32::from(radius), br);
                if book {
                    path.line_to(point(rect.center().x, rect.bottom() - px(1.35)));
                }
                path.line_to(bl + x * f32::from(left));
                if closed {
                    path.line_to(tl);
                } else {
                    path.curve_to(bl - y * f32::from(left), bl);
                    path.line_to(tl + y * f32::from(left));
                    path.curve_to(tl + x * f32::from(left), tl);
                }
                path.close();
                path.build()
            };
            if selected && let Ok(path) = outline(PathBuilder::fill()) {
                window.paint_path(path, tint.opacity(0.18));
            }
            if let Ok(path) = outline(PathBuilder::stroke(px(1.5))) {
                window.paint_path(path, tint);
            }
            if closed {
                let center = bounds.origin + point(px(width * 0.68), px(height * 0.26));
                window.paint_quad(
                    fill(Bounds::centered_at(center, size(px(2.5), px(2.5))), tint)
                        .corner_radii(px(1.25)),
                );
            } else {
                let center = bounds.origin + point(px(width * 0.5), px(height * 0.22));
                let mut camera = PathBuilder::stroke(px(1.5));
                camera.move_to(center - point(px(2.2), px(0.)));
                camera.line_to(center + point(px(0.), px(if book { 0.9 } else { 0. })));
                camera.line_to(center + point(px(2.2), px(0.)));
                if let Ok(path) = camera.build() {
                    window.paint_path(path, tint);
                }
            }
        },
    )
    .w(px(width))
    .h(px(height))
}
