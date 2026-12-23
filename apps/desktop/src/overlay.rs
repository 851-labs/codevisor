use desktop_ui::column;
use gpui::{
    AnyView, App, Div, IntoElement, MouseButton, Styled, Window, div, prelude::*, px, rgba,
};
use gpui_component::ActiveTheme;

pub struct Overlay {
    view: AnyView,
    width: f32,
    height: f32,
}

impl Overlay {
    pub fn new(view: impl Into<AnyView>, width: f32, height: f32) -> Self {
        Self {
            view: view.into(),
            width,
            height,
        }
    }

    pub fn render(
        &self,
        cx: &App,
        dismiss: impl Fn(&gpui::MouseDownEvent, &mut Window, &mut App) + 'static,
    ) -> impl IntoElement {
        scrim()
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .on_mouse_down(MouseButton::Left, dismiss),
            )
            .child(
                column()
                    .relative()
                    .occlude()
                    .w(px(self.width))
                    .max_w_full()
                    .h(px(self.height))
                    .max_h_full()
                    .overflow_hidden()
                    .rounded(px(18.))
                    .shadow_xl()
                    .border_1()
                    .border_color(cx.theme().border)
                    .bg(cx.theme().background)
                    .child(self.view.clone()),
            )
    }
}

fn scrim() -> Div {
    div()
        .absolute()
        .inset_0()
        .occlude()
        .bg(rgba(0x0000002a))
        .flex()
        .items_center()
        .justify_center()
        .p(px(24.))
}
