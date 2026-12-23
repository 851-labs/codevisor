use desktop_ui::{column, icon, row};
use gpui::{App, Div, ElementId, FocusHandle, FontWeight, Role, Stateful, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

pub(crate) fn overlay(
    focus: &FocusHandle,
    symbol: IconName,
    title: impl Into<String>,
    content: impl IntoElement,
    footer: impl IntoElement,
    cx: &App,
) -> Stateful<Div> {
    let title = title.into();
    let header = column()
        .items_center()
        .gap(px(8.))
        .child(
            div()
                .text_color(cx.theme().muted_foreground)
                .child(icon(symbol, 30.)),
        )
        .child(
            div()
                .font_weight(FontWeight::SEMIBOLD)
                .text_size(px(16.))
                .child(title.clone()),
        );
    let sheet = column()
        .id("sheet-content")
        .max_w(px(460.))
        .w_full()
        .max_h_full()
        .min_h_0()
        .overflow_y_scroll()
        .p(px(24.))
        .gap(px(20.))
        .rounded(px(16.))
        .bg(cx.theme().background)
        .shadow_lg()
        .child(header.flex_none())
        .child(div().flex_none().child(content))
        .child(div().flex_none().child(footer));
    column()
        .id("chat-sheet")
        .aria_label(title)
        .absolute()
        .inset_0()
        .occlude()
        .items_center()
        .justify_center()
        .p(px(16.))
        .text_size(px(13.))
        .bg(gpui::black().opacity(0.25))
        .track_focus(focus)
        .child(sheet)
}

pub(crate) fn button(
    id: impl Into<ElementId>,
    label: impl Into<String>,
    primary: bool,
    enabled: bool,
    cx: &App,
) -> Stateful<Div> {
    let label = label.into();
    let theme = cx.theme();
    let fill = if primary {
        theme.primary
    } else {
        theme.foreground.opacity(0.08)
    };
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .min_h(px(26.))
        .justify_center()
        .rounded(px(7.))
        .px(px(10.))
        .py(px(3.))
        .bg(fill)
        .when(primary, |s| s.text_color(theme.primary_foreground))
        .when(enabled, |s| s.cursor_pointer().hover(|h| h.opacity(0.8)))
        .when(!enabled, |s| s.opacity(0.5))
        .child(label)
}
