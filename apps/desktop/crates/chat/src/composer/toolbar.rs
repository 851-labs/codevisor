use super::mode;
use crate::{
    ChatPane,
    action::Action,
    controls::{self, spacer, tool},
    model_picker::{ChipLayout, PickerChip, picker_strip},
    submission::Busy,
};
use desktop_ui::row;
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl ChatPane {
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
            bar = bar.child(spacer());
        } else if self.api.client.is_runner() && self.draft.goal() {
            bar = bar
                .child(
                    mode("Exit goal mode", IconName::Target, cx)
                        .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
                )
                .child(spacer());
        } else {
            if !self.api.client.is_runner() {
                bar = bar.child(self.attach_button(cx));
            }
            bar = if self.draft.queue_id().is_none() {
                bar.child(picker_strip(cx, Self::settings))
            } else {
                bar.child(spacer())
            };
        }
        bar.child(self.actions(cx))
    }

    pub(crate) fn loading_model_chip(&self) -> bool {
        self.configuration.model().is_none()
            && self.pending_model.is_none()
            && (self.capabilities.is_some() || self.detail.is_none())
    }

    fn settings(
        &self,
        mut row: Div,
        room: gpui::Pixels,
        window: &gpui::Window,
        cx: &mut Context<Self>,
    ) -> Div {
        let config = &self.configuration;
        let selected = self
            .pending_model
            .as_ref()
            .map(|model| (model.harness.as_str(), model.name.as_str()))
            .or_else(|| {
                let name = config.selected_model_name(self.detail.as_ref()?)?;
                Some((self.harness(), name))
            });
        let summary = self
            .pending_model
            .is_none()
            .then(|| config.summary())
            .filter(|s| !s.is_empty());
        let mode_title = (self.pending_model.is_none() && !self.bot.conversation())
            .then(|| config.mode_title())
            .flatten();
        let layout = ChipLayout::new(
            room,
            selected.is_some(),
            summary.as_deref(),
            mode_title.is_some(),
            window,
        );
        if config.model().is_some()
            || self.pending_model.is_some()
            || (self.can_switch_harness(cx) && self.capabilities.is_none())
        {
            row = row.child(self.model_chip(PickerChip::Model(selected), layout, cx));
        } else if self.loading_model_chip() {
            row = row.child(controls::spinner());
        }
        if let Some(summary) = summary {
            row = row.child(self.model_chip(PickerChip::Parameters(&summary), layout, cx));
        }
        if let Some(title) = mode_title {
            row = row.child(self.model_chip(PickerChip::Mode(title), layout, cx));
        }
        if self.busy == Some(Busy::Configure) {
            row = row.child(controls::spinner());
        }
        if !self.bot.conversation()
            && let Some((true, pick)) = config.plan()
        {
            row = row.child(
                mode("Plan", IconName::Map, cx)
                    .on_click(cx.listener(move |this, _, w, cx| this.pick(pick.clone(), w, cx))),
            );
        }
        if self.draft.goal() {
            row = row.child(
                mode("Goal", IconName::Target, cx)
                    .on_click(cx.listener(|this, _, w, cx| this.cancel_edit(w, cx))),
            );
        }
        row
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
            || (self.busy.is_none() && !self.loading_commands() && self.menu.has_commands());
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
