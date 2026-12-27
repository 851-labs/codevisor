use gpui::{App, Context, Entity, Window, prelude::*};

use super::{
    ActiveHarness, ChipLayout, ManageHarnesses, Model, ModelPicker, ModelPreferences, PickerChip,
    PickerEvent, PickerKind, PickerMenu,
};
use crate::{ChatPane, action::Action, config::Pick, model_change::ModelChange};

impl ChatPane {
    pub(crate) fn can_switch_harness(&self, cx: &App) -> bool {
        self.detail.as_ref().is_some_and(|detail| detail.fresh())
            && self.outbox.read(cx).entries.is_empty()
    }

    pub(crate) fn model_chip(
        &self,
        chip: PickerChip<'_>,
        layout: ChipLayout,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let kind = chip.kind();
        chip.popover(
            self.menu.picker.as_ref(),
            self.busy.is_some() || self.scope.is_none(),
            layout,
            cx,
            cx.listener(move |this, open, window, cx| {
                if *open {
                    this.show_model_picker(kind, window, cx);
                } else if this.picker_kind(cx) == Some(kind) {
                    this.menu.close();
                    cx.notify();
                }
            }),
        )
    }

    pub(crate) fn refresh_model_picker(&mut self, cx: &mut Context<Self>) {
        if let Some(picker) = &self.menu.picker {
            let kind = picker.read(cx).kind();
            let menu = self.picker_contents(kind, cx);
            if menu.is_empty() && (kind != PickerKind::Models || !self.can_switch_harness(cx)) {
                self.menu.close();
            } else {
                picker.update(cx, |picker, cx| picker.update_menu(menu, cx));
            }
        }
    }

    fn picker_kind(&self, cx: &App) -> Option<PickerKind> {
        self.menu
            .picker
            .as_ref()
            .map(|picker| picker.read(cx).kind())
    }

    fn picker_contents(&self, kind: PickerKind, cx: &App) -> PickerMenu {
        match kind {
            PickerKind::Models => {
                let menu = self.catalog.chat_menu(ActiveHarness {
                    id: self.harness(),
                    account: self
                        .detail
                        .as_ref()
                        .and_then(|d| d.session.harness_account_id.as_deref()),
                    config: &self.configuration,
                    can_switch: self.can_switch_harness(cx),
                });
                if self.api.client.is_runner() {
                    menu.for_managed_harness("codex")
                } else {
                    menu
                }
            }
            PickerKind::Modes => self
                .configuration
                .modes
                .as_ref()
                .filter(|m| !m.available_modes.is_empty())
                .map_or_else(
                    || PickerMenu::settings(kind, &self.configuration.options),
                    PickerMenu::modes,
                ),
            _ => PickerMenu::settings(kind, &self.configuration.options),
        }
    }

    fn show_model_picker(&mut self, kind: PickerKind, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() || self.scope.is_none() {
            return;
        }
        self.recall_task = None;
        self.menu.close();
        let contents = self.picker_contents(kind, cx);
        let picker = cx.new(|cx| ModelPicker::new(contents, window, cx));
        cx.subscribe_in(&picker, window, Self::picker_event)
            .detach();
        self.menu.picker = Some(picker);
        if kind == PickerKind::Models && self.catalog.stale() && self.capabilities.is_none() {
            self.inspect(cx);
        }
        cx.notify();
    }

    fn picker_event(
        &mut self,
        picker: &Entity<ModelPicker>,
        event: &PickerEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.menu.picker.as_ref() != Some(picker) {
            return;
        }
        self.close_menu(window, cx);
        if self.api.client.is_runner() && !self.configuration.offers_runner_event(event) {
            return;
        }
        match event {
            PickerEvent::Manage(harness_id) => {
                self.catalog.invalidate();
                cx.emit(ManageHarnesses {
                    harness_id: harness_id.clone(),
                });
            }
            PickerEvent::Model(model) => self.choose_model(model, window, cx),
            PickerEvent::Setting { id, value } => {
                self.pick(
                    Pick::Config {
                        id: id.clone(),
                        value: value.clone(),
                    },
                    window,
                    cx,
                );
            }
            PickerEvent::Mode(id) => self.pick(Pick::Mode(id.clone()), window, cx),
            PickerEvent::Dismiss => {}
        }
    }

    fn choose_model(&mut self, model: &Model, window: &mut Window, cx: &mut Context<Self>) {
        let Some(detail) = &self.detail else { return };
        let switch = model.harness != self.harness();
        if self.busy.is_some() || (switch && !self.can_switch_harness(cx)) {
            return;
        }
        let change = ModelChange {
            model: model.clone(),
            switch,
            account: if switch {
                None
            } else {
                detail.session.harness_account_id.clone()
            },
            cwd: detail.session.cwd.clone(),
            remembered: ModelPreferences::settings(model, cx),
            saved: detail.session.config_selections.clone(),
        };
        self.pending_model = Some(model.clone());
        self.execute(Action::ChooseModel(change), window, cx);
    }
}
