use super::{Identity, LaunchEvent, Launcher};
use crate::{
    overlay::Overlay,
    picker::{Item, Pick, Picker},
};
use desktop_projects::{ProjectEvent, ProjectPicker};
use gpui::{Context, Window, prelude::*};
use gpui_kit_assets::IconName;

impl Launcher {
    pub(super) fn projects(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sending.is_some() || self.existing.is_some() {
            return;
        }
        let picker = cx.new(|cx| ProjectPicker::new(self.client.clone(), window, cx));
        cx.subscribe_in(
            &picker,
            window,
            |this, _, event: &ProjectEvent, window, cx| {
                match event {
                    ProjectEvent::Selected(project) => {
                        if &this.project != project {
                            this.project = project.clone();
                            this.identity = Identity::default();
                        }
                    }
                    ProjectEvent::Changed => return,
                    ProjectEvent::Close => {}
                }
                this.dismiss(window, cx);
            },
        )
        .detach();
        self.overlay = Some(Overlay::new(picker, 480., 450.));
        cx.notify();
    }

    pub(super) fn models(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sending.is_some() {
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
                        this.parameters.clear();
                    }
                    this.model = Some(model.clone());
                    this.preferred = Some(model.key());
                    cx.emit(LaunchEvent::Preferred(model.key()));
                } else {
                    cx.emit(LaunchEvent::Settings);
                }
            }
        })
        .detach();
        self.overlay = Some(Overlay::new(picker, 425., 432.));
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
                this.parameters.insert(field, value);
            }
            this.dismiss(window, cx);
        })
        .detach();
        self.overlay = Some(Overlay::new(picker, 370., 320.));
        cx.notify();
    }

    pub(super) fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.overlay = None;
        self.focus(window, cx);
        cx.notify();
    }
}
