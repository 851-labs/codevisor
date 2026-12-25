use super::Shell;
use desktop_ui::{Spinner, column};
use gpui::{Context, Div, KeyDownEvent, Role, div, prelude::*, px};
use gpui_component::{ActiveTheme, button::Button};

impl Shell {
    pub(in crate::shell) fn interrupted_panel(&self, title: &str, cx: &Context<Self>) -> Div {
        let Some(chat) = self
            .machines
            .recovery
            .selected
            .as_ref()
            .and_then(|lost| lost.chat.as_ref())
        else {
            return self.reconnecting(title, cx);
        };
        let status = format!("Reconnecting to {title}…");
        self.recovery_content(
            status,
            Some(
                chat.composer
                    .panel(chat.id, &chat.chat.title, "Send When Connected", cx),
            ),
            None,
            cx,
        )
    }

    pub(in crate::shell) fn reconnecting(&self, title: &str, cx: &Context<Self>) -> Div {
        self.recovery_panel(format!("Reconnecting to {title}…"), None, cx)
    }

    pub(in crate::shell) fn recovery_panel(
        &self,
        status: String,
        action: Option<Button>,
        cx: &Context<Self>,
    ) -> Div {
        self.recovery_content(status, None, action, cx)
    }

    pub(in crate::shell) fn recovery_content(
        &self,
        status: String,
        content: Option<Div>,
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
                    .map(desktop_ui::titlebar),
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
            .children(content)
            .children(action)
            .child(
                Button::new("choose-connection")
                    .label("Choose another connection")
                    .on_click(cx.listener(|shell, _, w, cx| shell.show_connections(w, cx))),
            )
    }
}
