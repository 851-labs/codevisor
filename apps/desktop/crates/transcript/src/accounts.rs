mod recovery;
mod usage;
pub(crate) use usage::Usage;
pub use usage::{AutoResume, CancelAutoResume};
#[cfg(test)]
mod tests;

use crate::{TranscriptPane, model::Turn};
use desktop_core::ConnectionId;
use desktop_ui::{icon, row};
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;
pub(crate) use recovery::{Recovery, Target};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenHarnessAccounts {
    pub session_id: String,
    pub connection_id: ConnectionId,
    pub harness_id: Option<String>,
}

impl TranscriptPane {
    pub fn set_harness_id(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        let id = id.filter(|id| !id.trim().is_empty());
        if self.harness_id != id {
            self.harness_id = id;
            cx.notify();
        }
    }

    fn account_target(&self) -> Option<Target> {
        if self.client.is_runner()
            || !self.interactive()
            || self.connection.is_some()
            || self.subagent.is_some()
            || self.bot_thread.is_reader()
            || self.has_open_bot_thread()
        {
            return None;
        }
        self.history.account_target(&self.session_id)
    }

    pub(crate) fn turn_account_target(&self, turn: &Arc<Turn>) -> Option<Target> {
        self.account_target().filter(|target| match target {
            Target::SignIn(owner) | Target::SwitchAccount(owner) => Arc::ptr_eq(turn, owner),
            Target::Banner(_) => false,
        })
    }

    pub(crate) fn sign_in_banner(&self, cx: &Context<Self>) -> Option<Div> {
        if !self.history.recovery.requires_sign_in() {
            return None;
        }
        let target = self.account_target()?;
        let Target::Banner(message) = &target else {
            return None;
        };
        Some(div().px(px(12.)).py(px(6.)).child(self.sign_in_notice(
            message.to_string(),
            target,
            cx,
        )))
    }

    pub(crate) fn sign_in_notice(
        &self,
        message: String,
        target: Target,
        cx: &Context<Self>,
    ) -> Div {
        row()
            .w_full()
            .min_w_0()
            .gap(px(8.))
            .px(px(12.))
            .py(px(6.))
            .rounded(px(14.))
            .text_size(px(12.))
            .text_color(cx.theme().danger)
            .bg(cx.theme().danger.opacity(0.08))
            .child(icon(IconName::TriangleAlert, 14.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .when(matches!(&target, Target::Banner(_)), |text| {
                        text.line_clamp(3)
                    })
                    .child(message),
            )
            .child(self.account_button(target, cx))
    }

    fn account_covered(&self) -> bool {
        self.media.viewer.is_some()
            || self.media.menu_open()
            || self.plugins.covered
            || self.selection.anchor.is_some()
    }

    pub(crate) fn account_button(&self, target: Target, cx: &Context<Self>) -> Button {
        let event = OpenHarnessAccounts {
            session_id: self.session_id.clone(),
            connection_id: self.client.connection_id(),
            harness_id: self.harness_id.clone(),
        };
        let button = match &target {
            Target::SignIn(_) | Target::Banner(_) => Button::new("harness-sign-in")
                .label("Sign In")
                .small()
                .ghost(),
            Target::SwitchAccount(_) => Button::new("switch-harness-account")
                .label("Switch Account")
                .primary()
                .w_full(),
        };
        button.on_click(cx.listener(move |pane, _, _, cx| {
            cx.stop_propagation();
            if pane.account_covered()
                || pane.harness_id != event.harness_id
                || !pane
                    .account_target()
                    .is_some_and(|current| current.same(&target))
            {
                return;
            }
            cx.emit(event.clone());
        }))
    }
}
