use crate::{
    git::{CloneSheet, Phase},
    widgets::{button, caption, error, sheet},
};
use desktop_ui::{column, row};
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::{Disableable as _, button::ButtonVariants as _};

impl CloneSheet {
    pub(super) fn access_prompt(&self, cx: &Context<Self>) -> Div {
        let checking = matches!(self.phase, Phase::Checking { .. });
        let details = column()
            .gap(px(12.))
            .when_some(self.target.plan.as_ref(), |view, plan| {
                view.child(caption(
                    format!("Check access to {} before forking the bot.", plan.name),
                    cx,
                ))
                .child(Self::read_only("Repository URL", &plan.url))
            })
            .map(|view| match &self.phase {
                Phase::Checked(check) => view.child(self.access(check, cx)),
                _ => view,
            })
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            });
        sheet()
            .child(self.title("Git Access", cx))
            .child(
                div()
                    .id("git-access-problem")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .child(details),
            )
            .child(
                row().justify_between().child(self.cancel_button(cx)).child(
                    button("check-access", "Check Again")
                        .primary()
                        .disabled(!self.can_check(cx))
                        .loading(checking)
                        .on_click(cx.listener(|this, _, _, cx| this.check(cx))),
                ),
            )
    }
}
