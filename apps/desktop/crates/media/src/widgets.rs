use desktop_ui::{SystemIcon, column, icon, material, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

pub fn tool(
    id: impl Into<ElementId>,
    glyph: IconName,
    label: impl Into<SharedString>,
    cx: &App,
) -> Stateful<Div> {
    let label = label.into();
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .size(px(24.))
        .flex_shrink_0()
        .justify_center()
        .rounded(px(6.))
        .text_color(cx.theme().muted_foreground)
        .hover(|s| {
            s.bg(cx.theme().foreground.opacity(0.08))
                .text_color(cx.theme().foreground)
        })
        .cursor_pointer()
        .child(icon(glyph, 14.))
        .tooltip(move |win, cx| Tooltip::new(label.clone()).build(win, cx))
}

pub fn button(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    active: bool,
    cx: &App,
) -> Stateful<Div> {
    let label = label.into();
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .flex_shrink_0()
        .justify_center()
        .px(px(7.))
        .h(px(23.))
        .rounded(px(6.))
        .text_size(px(11.))
        .font_weight(FontWeight::MEDIUM)
        .when(active, |s| s.bg(cx.theme().foreground.opacity(0.09)))
        .hover(|s| s.bg(cx.theme().foreground.opacity(0.12)))
        .cursor_pointer()
        .child(label)
}

pub fn empty_state(
    title: &'static str,
    description: &'static str,
    glyph: SystemIcon,
    cx: &App,
) -> Div {
    let secondary = if cx.theme().is_dark() {
        material::secondary(cx)
    } else {
        black().opacity(0.43)
    };
    column()
        .flex_1()
        .min_h_0()
        .w_full()
        .items_center()
        .justify_center()
        .px(px(18.))
        .pb(px(17.))
        .text_center()
        .text_size(px(15.))
        .line_height(px(20.))
        .text_color(secondary)
        .child(glyph.color(secondary.opacity(0.75)))
        .child(
            div()
                .mt(px(22.))
                .mb(px(5.))
                .font_weight(FontWeight::SEMIBOLD)
                .child(title),
        )
        .child(div().w_full().max_w(px(320.)).child(description))
}

pub fn hint(
    title: impl Into<SharedString>,
    description: impl Into<SharedString>,
    glyph: IconName,
    cx: &App,
) -> Div {
    column()
        .flex_1()
        .min_h_0()
        .w_full()
        .items_center()
        .justify_center()
        .gap(px(7.))
        .px(px(22.))
        .text_center()
        .text_color(cx.theme().muted_foreground)
        .child(icon(glyph, 30.))
        .child(
            div()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(cx.theme().foreground)
                .child(title.into()),
        )
        .child(muted(description, cx).text_size(px(12.)))
}

pub fn label(value: impl Into<SharedString>) -> Div {
    div().min_w_0().flex_1().truncate().child(value.into())
}

pub fn bytes(bytes: u64) -> String {
    let mut n = bytes as f64;
    for suffix in ["B", "KB", "MB", "GB", "TB"] {
        if n < 1000. || suffix == "TB" {
            if suffix == "B" || n >= 100. {
                return format!("{n:.0} {suffix}");
            }
            return format!("{n:.1} {suffix}");
        }
        n /= 1000.;
    }
    unreachable!()
}

pub fn copy(text: impl Into<String>, cx: &mut App) {
    crate::clipboard::invalidate(cx);
    cx.write_to_clipboard(ClipboardItem::new_string(text.into()));
}
