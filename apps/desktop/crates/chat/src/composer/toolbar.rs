use super::mode;
use crate::{
    ChatPane,
    action::Action,
    controls::{self, spacer, tool},
    menu::Kind,
    model_picker::PickerChip,
    submission::Busy,
};
use desktop_ui::row;
use gpui::{Context, Div, Stateful, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl ChatPane {
    pub(super) fn attach_button(&self, cx: &Context<Self>) -> Stateful<Div> {
        tool("attach", IconName::Plus, "Attach", cx)
            .on_click(cx.listener(|this, _, w, cx| this.open(Kind::Attach, w, cx)))
    }

    pub(super) fn toolbar(&self, cx: &mut Context<Self>) -> Div {
        let mut bar = row()
            .w_full()
            .min_w_0()
            .h(px(26.))
            .gap(px(10.))
            .text_size(px(12.));
        if self.draft.revising() {
            bar = bar.child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .text_size(px(10.))
                    .child("esc to cancel"),
            );
        } else if self.api.client.is_runner() {
            if self.draft.goal() {
                bar = bar.child(
                    mode("Exit goal mode", IconName::Target, cx)
                        .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
                );
            } else if self.draft.queue_id().is_none() {
                bar = bar.children(self.settings(cx));
            }
        } else {
            bar = bar.child(self.attach_button(cx));
            if self.draft.queue_id().is_none() {
                bar = bar.children(self.settings(cx));
            }
        }
        bar.child(spacer()).child(self.actions(cx))
    }

    pub(crate) fn loading_model_chip(&self) -> bool {
        self.configuration.model().is_none()
            && self.pending_model.is_none()
            && (self.capabilities.is_some() || self.detail.is_none())
    }

    fn settings(&self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let mut items = Vec::new();
        let config = &self.configuration;
        let selected = self
            .pending_model
            .as_ref()
            .map(|model| (model.harness.as_str(), model.name.as_str()))
            .or_else(|| {
                let name = config.selected_model_name(self.detail.as_ref()?)?;
                Some((self.harness(), name))
            });
        if config.model().is_some()
            || self.pending_model.is_some()
            || (self.can_switch_harness(cx) && self.capabilities.is_none())
        {
            items.push(
                self.model_chip(PickerChip::Model(selected), cx)
                    .into_any_element(),
            );
        } else if self.loading_model_chip() {
            items.push(controls::spinner().into_any_element());
        }
        if self.pending_model.is_none() {
            let summary = config.summary();
            if !summary.is_empty() {
                items.push(
                    self.model_chip(PickerChip::Parameters(&summary), cx)
                        .into_any_element(),
                );
            }
            if !self.bot.conversation()
                && let Some(title) = config.mode_title()
            {
                items.push(
                    self.model_chip(PickerChip::Mode(title), cx)
                        .into_any_element(),
                );
            }
        }
        if self.busy == Some(Busy::Configure) {
            items.push(controls::spinner().into_any_element());
        }
        if !self.bot.conversation()
            && let Some((true, pick)) = config.plan()
        {
            items.push(
                mode("Plan", IconName::Map, cx)
                    .on_click(cx.listener(move |this, _, w, cx| this.pick(pick.clone(), w, cx)))
                    .into_any_element(),
            );
        }
        if self.draft.goal() {
            items.push(
                mode("Goal", IconName::Target, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx)))
                    .into_any_element(),
            );
        }
        items
    }

    pub(super) fn actions(&self, cx: &mut Context<Self>) -> Div {
        let mut controls = row().gap(px(4.)).flex_none();
        let queue = self.draft.queue_id().is_some();
        let editing = queue || self.draft.revising();
        let runner = self.api.client.is_runner();
        if editing {
            let (symbol, help) = if queue {
                (IconName::X, "Cancel editing (esc)")
            } else if runner {
                (
                    IconName::ArrowLeft,
                    "Cancel goal edit and restore draft (esc)",
                )
            } else {
                (IconName::ArrowLeft, "Back — keep the current goal (esc)")
            };
            controls = controls.child(
                tool("cancel-edit", symbol, help, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
            );
        }
        if self.running() && (!editing || runner) {
            if self.busy == Some(Busy::Stop) {
                controls = controls.child(controls::spinner());
            } else {
                let muted = cx.theme().muted_foreground;
                controls = controls.child(
                    row()
                        .id("stop")
                        .size(px(26.))
                        .justify_center()
                        .cursor_pointer()
                        .role(gpui::Role::Button)
                        .aria_label("Stop")
                        .border_1()
                        .rounded_full()
                        .border_color(muted.opacity(0.35))
                        .hover(move |s| s.bg(muted.opacity(0.08)))
                        .child(div().size(px(10.)).rounded(px(2.)).bg(muted))
                        .on_click(cx.listener(|this, _, w, cx| this.execute(Action::Stop, w, cx))),
                );
            }
            if !self.has_draft(cx) {
                return controls;
            }
        }
        if self.saving() {
            return controls.child(controls::spinner());
        }
        let (symbol, help) = if queue {
            (IconName::Check, "Save queued message (↩)")
        } else {
            (IconName::ArrowUp, "Send (↩)")
        };
        let enabled = self.enabled(cx)
            || (self.busy.is_none()
                && !self.loading_commands()
                && !self.menu.rows.is_empty()
                && self.menu.kind == Some(Kind::Slash));
        controls.child(
            controls::submit("submit", symbol, help, enabled, cx).when(enabled, |s| {
                s.on_click(cx.listener(move |this, _, w, cx| {
                    if queue {
                        this.save_queue_edit(w, cx);
                    } else {
                        this.submit(false, w, cx);
                    }
                }))
            }),
        )
    }
}
