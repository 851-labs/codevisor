use desktop_ui::{Spinner, column, icon, material, row, system_icon};
use gpui::{App, Div, ElementId, FontWeight, Role, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, Icon, Sizable, tooltip::Tooltip};
use gpui_kit_assets::IconName;

pub fn surface(cx: &App) -> Div {
    let background = cx.theme().background;
    let ink = cx.theme().foreground;
    let radius = desktop_ui::dimensions(cx).composer_radius;
    let edge = |angle| {
        div()
            .w(px(radius * 2.))
            .h_full()
            .rounded(px(radius))
            .bg(gpui::linear_gradient(
                angle,
                gpui::linear_color_stop(ink.opacity(0.026), 0.),
                gpui::linear_color_stop(ink.opacity(0.), 0.28),
            ))
    };
    let sides = row()
        .absolute()
        .inset_0()
        .justify_between()
        .child(edge(90.))
        .child(edge(270.));
    let sheen = div()
        .absolute()
        .top_0()
        .left_0()
        .right_0()
        .h(px(radius.max(24.)))
        .rounded_t(px(radius))
        .bg(gpui::linear_gradient(
            180.,
            gpui::linear_color_stop(ink.opacity(0.025), 0.32),
            gpui::linear_color_stop(ink.opacity(0.), 0.95),
        ));
    material::elevated(column(), cx)
        .w_full()
        .min_w_0()
        .rounded(px(radius))
        .border_1()
        .border_color(background)
        .bg(background.blend(ink.opacity(0.004)))
        .relative()
        .child(sides)
        .child(sheen)
}

pub fn attach_icon(cx: &App) -> desktop_ui::SystemIcon {
    system_icon("plus", IconName::Plus, 16)
        .points(14)
        .weight(FontWeight::MEDIUM)
        .color(material::secondary(cx))
}

pub(crate) fn tool(
    id: impl Into<ElementId>,
    name: IconName,
    label: &'static str,
    cx: &App,
) -> Stateful<Div> {
    let hover = cx.theme().foreground.opacity(0.06);
    row()
        .id(id)
        .size(px(26.))
        .flex_none()
        .justify_center()
        .rounded_full()
        .cursor_pointer()
        .role(Role::Button)
        .aria_label(label)
        .text_color(cx.theme().muted_foreground)
        .hover(move |s| s.bg(hover))
        .tooltip(move |w, cx| Tooltip::new(label).build(w, cx))
        .child(match name {
            IconName::Plus => attach_icon(cx).into_any_element(),
            _ => icon(name, 14.).into_any_element(),
        })
}

pub(crate) fn submit(
    id: &'static str,
    name: IconName,
    label: &'static str,
    enabled: bool,
    cx: &App,
) -> Stateful<Div> {
    let theme = cx.theme();
    let active = theme.primary;
    let symbol = match name {
        IconName::Check => "checkmark",
        _ => "arrow.up",
    };
    let mut button = row()
        .id(id)
        .size(px(26.))
        .flex_none()
        .justify_center()
        .rounded_full()
        .role(Role::Button)
        .aria_label(label)
        .tooltip(move |w, cx| Tooltip::new(label).build(w, cx))
        .child(
            system_icon(symbol, name, 16)
                .points(12)
                .weight(FontWeight::BOLD),
        );
    if enabled {
        button = button
            .cursor_pointer()
            .bg(active.opacity(0.9))
            .hover(move |s| s.bg(active))
            .text_color(gpui::white());
    } else {
        button = button
            .a11y_synthetic_children(|tree| tree.parent_node().set_disabled())
            .bg(material::label(cx).opacity(if theme.is_dark() { 0.1 } else { 0.04 }))
            .text_color(material::label(cx).opacity(0.19));
    }
    button
}

pub(crate) fn spinner() -> Div {
    row()
        .size(px(26.))
        .justify_center()
        .child(Spinner::new().small())
}

pub(crate) fn spacer() -> Div {
    div().flex_1().min_w_0()
}

pub(crate) fn harness(id: &str) -> Icon {
    desktop_icons::harness(id, 15.)
}
