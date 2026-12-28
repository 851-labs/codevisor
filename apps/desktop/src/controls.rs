use desktop_ui::{icon, row};
use gpui::{App, Div, ElementId, Role, Stateful, prelude::*, px};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

pub use desktop_ui::{focus_ring, keyboard_button};

pub fn tool(
    id: impl Into<ElementId>,
    label: &'static str,
    glyph: IconName,
    cx: &App,
) -> Stateful<Div> {
    icon_button(id, label, cx)
        .size(px(26.))
        .text_color(cx.theme().muted_foreground)
        .child(icon(glyph, 15.))
}

pub fn panel_icon(symbol: &'static str, glyph: IconName, cx: &App) -> impl IntoElement {
    let dimensions = desktop_ui::dimensions(cx);
    let slot = if cfg!(target_os = "macos") { 24 } else { 19 };
    let icon = desktop_ui::system_icon(symbol, glyph, slot)
        .points(dimensions.panel_symbol)
        .physical_size()
        .color(desktop_ui::material::label(cx));
    PanelIcon(icon)
}

#[derive(IntoElement)]
struct PanelIcon(desktop_ui::SystemIcon);

impl RenderOnce for PanelIcon {
    fn render(self, window: &mut gpui::Window, _: &mut App) -> impl IntoElement {
        let scale = window.scale_factor();
        gpui::div()
            .flex_none()
            .when(cfg!(target_os = "macos") && scale > 1., |d| {
                d.relative().top(px(-1. / scale))
            })
            .child(self.0)
    }
}

pub fn toolbar_button(
    id: &'static str,
    label: &'static str,
    backdrop: gpui::Hsla,
    cx: &App,
) -> Stateful<Div> {
    toolbar_control(id, backdrop, cx)
        .role(Role::Button)
        .aria_label(label)
        .tooltip(move |w, cx| Tooltip::new(label).build(w, cx))
}

pub fn toolbar_control(id: &'static str, backdrop: gpui::Hsla, cx: &App) -> Stateful<Div> {
    let dimensions = desktop_ui::dimensions(cx);
    let tint = cx.theme().foreground;
    row()
        .id(id)
        .cursor_pointer()
        .justify_center()
        .flex_none()
        .rounded_full()
        .group(id)
        .relative()
        .size(px(dimensions.panel_button))
        .map(desktop_ui::titlebar_control)
        .child(
            desktop_ui::material::toolbar_plate(backdrop, cx).child(
                gpui::div()
                    .id("feedback")
                    .absolute()
                    .inset_0()
                    .rounded_full()
                    .group_hover(id, |view| view.bg(tint.opacity(0.07)))
                    .group_active(id, |view| view.bg(tint.opacity(0.14))),
            ),
        )
}

fn icon_button(id: impl Into<ElementId>, label: &'static str, cx: &App) -> Stateful<Div> {
    let hover = cx.theme().foreground.opacity(0.07);
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(label)
        .cursor_pointer()
        .justify_center()
        .flex_none()
        .rounded_full()
        .tooltip(move |w, cx| Tooltip::new(label).build(w, cx))
        .hover(move |d| d.bg(hover))
}

pub fn pill(id: impl Into<ElementId>, label: &'static str, cx: &App) -> Stateful<Div> {
    let hover = cx.theme().muted;
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(label)
        .cursor_pointer()
        .justify_center()
        .flex_none()
        .h(px(30.))
        .px(px(8.))
        .gap(px(6.))
        .rounded_full()
        .text_size(px(12.))
        .border_1()
        .border_color(cx.theme().border)
        .shadow_sm()
        .bg(cx.theme().background.opacity(0.58))
        .hover(move |d| d.bg(hover))
}
