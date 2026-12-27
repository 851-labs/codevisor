use super::{Control, Launcher};
use desktop_chat::{
    ManageHarnesses,
    model_picker::{ChipLayout, ModelPicker, PickerChip, PickerEvent, PickerKind, PickerMenu},
};
use desktop_projects::ProjectPicker;
use gpui::{App, Context, Entity, Window, prelude::*};

pub(super) enum Menu {
    Machine(Entity<super::machine_picker::MachinePicker>),
    Model(Entity<ModelPicker>),
    Picker(Control, Entity<ProjectPicker>),
}

impl Launcher {
    fn picker_disabled(&self, kind: PickerKind) -> bool {
        if self.following_active() {
            return self
                .next_selection()
                .is_none_or(|selection| !selection.ready());
        }
        self.configuration_locked()
            || !self.routed()
            || self.draft.target.pending()
            || !self.runner_ready()
            || (kind == PickerKind::Modes && self.runner_destination())
    }

    pub(super) fn model_chip(
        &self,
        chip: PickerChip<'_>,
        layout: ChipLayout,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let kind = chip.kind();
        let picker = self.model_picker();
        chip.popover(
            picker,
            self.picker_disabled(kind),
            layout,
            cx,
            cx.listener(move |this, open, w, cx| {
                if *open {
                    this.show_picker(kind, w, cx);
                } else if this.picker_kind(cx) == Some(kind) {
                    this.close_picker(cx);
                }
            }),
        )
    }

    pub(super) fn model_picker(&self) -> Option<&Entity<ModelPicker>> {
        if let Some(Menu::Model(picker)) = &self.menu {
            Some(picker)
        } else {
            None
        }
    }

    fn picker_kind(&self, cx: &App) -> Option<PickerKind> {
        self.model_picker().map(|picker| picker.read(cx).kind())
    }

    fn contents(&self, kind: PickerKind) -> PickerMenu {
        let selection = self.next_selection().unwrap_or(&self.selection);
        match kind {
            PickerKind::Models => {
                let menu = self.catalog.model_menu(selection.model());
                if self.runner_destination() {
                    menu.for_managed_harness("codex")
                } else if self.following_active() {
                    menu.for_managed_harness(selection.harness().unwrap_or_default())
                } else {
                    menu
                }
            }
            PickerKind::Modes => selection.config().map_or_else(
                || PickerMenu::settings(kind, &[]),
                |config| config.mode_menu(),
            ),
            PickerKind::Parameters => PickerMenu::settings(kind, selection.options()),
        }
    }

    pub(super) fn show_picker(
        &mut self,
        kind: PickerKind,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.picker_disabled(kind) {
            return;
        }
        self.dismiss_commands(cx);
        let menu = self.contents(kind);
        let picker = cx.new(|cx| ModelPicker::new(menu, window, cx));
        let following = self.following_active();
        cx.subscribe_in(
            &picker,
            window,
            move |this, picker, event: &PickerEvent, w, cx| {
                if following == this.following_active() {
                    this.picker_event(picker, event, w, cx);
                }
            },
        )
        .detach();
        self.menu = Some(Menu::Model(picker));
        if kind == PickerKind::Models && !following {
            if self.catalog.stale() && self.loading.is_none() {
                super::Catalog::forget_directory(&self.client, self.cwd(), cx);
                self.load_models(cx);
            } else {
                self.load_alternatives(cx);
            }
        }
        cx.notify();
    }

    pub(super) fn refresh_picker(&mut self, cx: &mut Context<Self>) {
        if let Some(picker) = self.model_picker() {
            let kind = picker.read(cx).kind();
            let menu = self.contents(kind);
            if menu.is_empty() && kind != PickerKind::Models {
                self.close_picker(cx);
            } else {
                picker.update(cx, |picker, cx| picker.update_menu(menu, cx));
            }
        }
    }

    fn picker_event(
        &mut self,
        picker: &Entity<ModelPicker>,
        event: &PickerEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.model_picker() != Some(picker) {
            return;
        }
        self.dismiss(window, cx);
        if self.following_active() {
            self.configure_next(event, cx);
            return;
        }
        match event {
            PickerEvent::Model(model) if self.runner_destination() && model.harness != "codex" => {}
            PickerEvent::Model(model) => self.resolve_model(model.clone(), true, cx),
            PickerEvent::Mode(_) | PickerEvent::Manage(_) if self.runner_destination() => {}
            PickerEvent::Setting { .. } | PickerEvent::Mode(_) => self.configure(event, cx),
            PickerEvent::Manage(harness_id) => {
                self.catalog.invalidate();
                cx.emit(ManageHarnesses {
                    harness_id: harness_id.clone(),
                });
            }
            PickerEvent::Dismiss => {}
        }
    }

    pub(super) fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        self.focus(window, cx);
        cx.notify();
    }
}
