use super::{BrowserPane, Dimensions, Viewport};
use crate::commands::Command;
use desktop_ui::{column, muted, row};
use gpui::{Context, Div, Entity, Role, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Selectable, Sizable,
    button::{Button, ButtonVariants},
    input::{Input, InputState},
};
use gpui_kit_assets::IconName as Icon;

const PRESETS: [(&str, Icon, Dimensions); 4] = [
    ("Responsive", Icon::Laptop, Dimensions::RESPONSIVE),
    ("Phone", Icon::Smartphone, Dimensions::PHONE),
    ("Tablet", Icon::Tablet, Dimensions::TABLET),
    ("Desktop", Icon::Monitor, Dimensions::DESKTOP),
];

fn field(state: &Entity<InputState>, label: &'static str) -> Div {
    div().flex_none().w(px(65.)).child(
        Input::new(state)
            .small()
            .aria_label(label)
            .text_align(gpui::TextAlign::Center),
    )
}

fn tool(label: &'static str, icon: Icon) -> Button {
    Button::new(label)
        .icon(icon)
        .small()
        .ghost()
        .accessibility_label(label)
        .tooltip(label)
}

impl Viewport {
    pub(crate) fn controls(&self, cx: &mut Context<BrowserPane>) -> Div {
        let presets = row()
            .gap(px(2.))
            .flex_none()
            .children(PRESETS.map(|(name, glyph, size)| {
                let label = format!("{name} · {} × {}", size.width, size.height);
                Button::new(name)
                    .icon(glyph)
                    .small()
                    .ghost()
                    .selected(self.size == size)
                    .accessibility_label(label.clone())
                    .tooltip(label)
                    .on_click(cx.listener(move |pane, _, w, cx| pane.resize_viewport(size, w, cx)))
            }));
        let fields = row()
            .gap(px(5.))
            .flex_none()
            .child(field(&self.width, "Viewport width"))
            .child(muted("×", cx))
            .child(field(&self.height, "Viewport height"))
            .child(
                tool("Apply dimensions", Icon::Check)
                    .on_click(cx.listener(|p, _, w, cx| p.apply_dimensions(false, w, cx))),
            );
        let actions = row()
            .gap(px(4.))
            .flex_none()
            .child(
                tool("Rotate viewport", Icon::RotateCw)
                    .on_click(cx.listener(|p, _, w, cx| p.apply_dimensions(true, w, cx))),
            )
            .child(
                Button::new("reset-viewport")
                    .small()
                    .ghost()
                    .label("Reset")
                    .accessibility_label("Reset viewport")
                    .on_click(cx.listener(|p, _, w, cx| p.command(Command::Viewport, w, cx))),
            );
        column()
            .flex_none()
            .w_full()
            .min_w_0()
            .gap(px(4.))
            .bg(cx.theme().background)
            .border_b_1()
            .border_color(cx.theme().border)
            .px(px(6.))
            .py(px(5.))
            .child(
                row()
                    .id("viewport-controls")
                    .role(Role::Group)
                    .aria_label("Responsive View")
                    .flex_wrap()
                    .justify_center()
                    .w_full()
                    .gap(px(8.))
                    .child(presets)
                    .child(fields)
                    .child(actions),
            )
            .when(self.invalid, |d| {
                d.child(
                    div()
                        .id("viewport-validation")
                        .role(Role::Alert)
                        .text_center()
                        .text_color(cx.theme().danger)
                        .child("Enter a width and height from 1 to 10,000 pixels."),
                )
            })
    }
}
