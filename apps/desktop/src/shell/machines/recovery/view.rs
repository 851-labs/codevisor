use super::Shell;
use desktop_ui::column;
use gpui::{Context, Div, KeyDownEvent, Role, WindowControlArea, div, prelude::*, px};
use gpui_component::{ActiveTheme, button::Button, spinner::Spinner};

impl Shell {
    pub(in crate::shell) fn reconnecting(&self, title: &str, cx: &Context<Self>) -> Div {
        self.recovery_panel(format!("Reconnecting to {title}…"), None, cx)
    }

    pub(in crate::shell) fn recovery_panel(
        &self,
        status: String,
        action: Option<Button>,
        cx: &Context<Self>,
    ) -> Div {
        column()
            .track_focus(&self.recovery_focus)
            .on_key_down(cx.listener(|shell, event: &KeyDownEvent, w, cx| {
                if event.keystroke.key == "escape"
                    && event.keystroke.modifiers == Default::default()
                {
                    shell.show_connections(w, cx);
                    cx.stop_propagation();
                }
            }))
            .size_full()
            .items_center()
            .justify_center()
            .bg(cx.theme().background)
            .gap_3()
            .child(
                div()
                    .absolute()
                    .top_0()
                    .w_full()
                    .h(px(52.))
                    .window_control_area(WindowControlArea::Drag),
            )
            .when(action.is_none(), |panel| panel.child(Spinner::new()))
            .child(
                div()
                    .id("reconnecting")
                    .role(Role::Status)
                    .max_w_full()
                    .px_4()
                    .max_w(px(460.))
                    .text_center()
                    .child(status),
            )
            .children(action)
            .child(
                Button::new("choose-connection")
                    .label("Choose another connection")
                    .on_click(cx.listener(|shell, _, w, cx| shell.show_connections(w, cx))),
            )
    }
}
