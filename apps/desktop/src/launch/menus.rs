use super::{Control, LaunchEvent, Launcher};
use crate::{
    overlay::Overlay,
    picker::{Item, Pick, Picker},
};
use desktop_projects::ProjectPicker;
use gpui::{Context, Entity, FocusHandle, Window, prelude::*};
use gpui_kit_assets::IconName;

pub(super) enum Menu {
    Modal(Overlay),
    Add(FocusHandle, Entity<ProjectPicker>),
    Picker(Control, Entity<ProjectPicker>),
}

impl Launcher {
    pub(super) fn models(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sending.is_some() || !self.models_ready() {
            return;
        }
        let models = self.catalog.models();
        let mut choices = models
            .iter()
            .map(|m| Item::new(&m.name, &m.section).terms(&m.value))
            .collect::<Vec<_>>();
        choices.push(Item::new("Manage Harnesses…", "Settings").icon(IconName::Settings));
        let picker = cx.new(|cx| Picker::new("Search models", choices, window, cx));
        cx.subscribe_in(&picker, window, move |this, _, event: &Pick, window, cx| {
            this.dismiss(window, cx);
            if let Pick::Selected(index) = event {
                if let Some(model) = models.get(*index) {
                    if this.model.as_ref() != Some(model) {
                        this.draft.parameters.clear();
                    }
                    this.model = Some(model.clone());
                    this.draft.preferred = Some(model.key());
                    this.save_draft(cx);
                    cx.emit(LaunchEvent::Preferred(model.key()));
                } else {
                    cx.emit(LaunchEvent::Settings);
                }
            }
        })
        .detach();
        self.menu = Some(Menu::Modal(Overlay::new(picker, 425., 432.)));
        cx.notify();
    }

    pub(super) fn parameters_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sending.is_some() {
            return;
        }
        let Some(model) = self.model.as_ref() else {
            return;
        };
        let mut fields = Vec::new();
        let mut choices = Vec::new();
        for option in self.catalog.options(&model.harness) {
            let current = self
                .draft
                .parameters
                .get(&option.id)
                .unwrap_or(&option.current_value);
            for choice in &option.options {
                let mut item = Item::new(&choice.name, &option.name);
                if &choice.value == current {
                    item = item.icon(IconName::Check);
                }
                fields.push((option.id.clone(), choice.value.clone()));
                choices.push(item);
            }
        }
        let picker = cx.new(|cx| Picker::new("Model parameters", choices, window, cx));
        cx.subscribe_in(&picker, window, move |this, _, event: &Pick, window, cx| {
            if let Pick::Selected(index) = event {
                let (field, value) = fields[*index].clone();
                this.draft.parameters.insert(field, value);
                this.save_draft(cx);
            }
            this.dismiss(window, cx);
        })
        .detach();
        self.menu = Some(Menu::Modal(Overlay::new(picker, 370., 320.)));
        cx.notify();
    }

    pub(super) fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        self.focus(window, cx);
        cx.notify();
    }
}
