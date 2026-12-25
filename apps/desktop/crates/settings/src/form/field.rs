use super::*;
use gpui_component::checkbox::Checkbox;
use gpui_component::input::{Input, Textarea};

impl Field {
    pub fn new(key: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            label: label.into(),
            help: String::new(),
            hint: String::new(),
            value: String::new(),
            required: false,
            condition: None,
            kind: Kind::Text {
                masked: false,
                input: None,
            },
        }
    }
    pub fn help(mut self, help: impl Into<String>) -> Self {
        self.help = help.into();
        self
    }
    pub fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = hint.into();
        self
    }
    pub fn initial(mut self, value: impl Into<String>) -> Self {
        self.value = value.into();
        self
    }
    pub fn required(mut self) -> Self {
        self.required = true;
        self
    }
    pub fn secret(mut self) -> Self {
        self.kind = Kind::Text {
            masked: true,
            input: None,
        };
        self
    }
    pub fn area(mut self, height: f32) -> Self {
        self.kind = Kind::Area {
            height,
            read_only: false,
            input: None,
        };
        self
    }
    pub fn preview_area(mut self, height: f32) -> Self {
        self.kind = Kind::Area {
            height,
            read_only: true,
            input: None,
        };
        self
    }
    pub fn toggle(mut self, on: bool) -> Self {
        self.value = on.to_string();
        self.kind = Kind::Toggle;
        self
    }
    pub fn checkbox(mut self, checked: bool) -> Self {
        self.value = checked.to_string();
        self.kind = Kind::Checkbox;
        self
    }
    pub fn generated(mut self, value: String) -> Self {
        self.kind = Kind::Generated;
        self.value = value;
        self
    }
    pub fn info(mut self, value: impl Into<String>) -> Self {
        self.kind = Kind::Info;
        self.value = value.into();
        self
    }
    pub fn button(mut self, title: impl Into<String>, action: Action) -> Self {
        self.kind = Kind::Button(title.into(), action);
        self
    }
    pub fn choice(mut self, choices: Vec<(String, String)>) -> Self {
        self.kind = Kind::Choice(choices);
        self
    }
    pub fn when(mut self, key: impl Into<String>, value: impl Into<String>, equal: bool) -> Self {
        self.condition = Some((key.into(), value.into(), equal));
        self
    }
    pub(super) fn mount(
        &mut self,
        window: &mut Window,
        cx: &mut Context<SettingsPane>,
        watch: bool,
    ) {
        match &mut self.kind {
            Kind::Text { masked, input } if input.is_none() => {
                let state = cx.new(|cx| {
                    InputState::new(window, cx)
                        .masked(*masked)
                        .placeholder(self.hint.clone())
                        .default_value(std::mem::take(&mut self.value))
                });
                cx.subscribe(&state, move |pane, _, event: &InputEvent, cx| match event {
                    InputEvent::PressEnter { .. } => pane.submit(cx),
                    InputEvent::Change if watch || pane.error.is_some() => {
                        pane.error = None;
                        cx.notify();
                    }
                    _ => (),
                })
                .detach();
                *input = Some(state);
            }
            Kind::Area { input, .. } if input.is_none() => {
                let state = cx.new(|cx| {
                    TextareaState::new(window, cx)
                        .rows(6)
                        .placeholder(self.hint.clone())
                        .default_value(std::mem::take(&mut self.value))
                });
                cx.subscribe(&state, move |pane, _, event: &InputEvent, cx| {
                    if matches!(event, InputEvent::Change) && (watch || pane.error.is_some()) {
                        pane.error = None;
                        cx.notify();
                    }
                })
                .detach();
                *input = Some(state);
            }
            _ => (),
        }
    }
    pub(super) fn read(&self, cx: &App) -> String {
        match &self.kind {
            Kind::Text {
                input: Some(input), ..
            } => input.read(cx).value().to_string(),
            Kind::Area {
                input: Some(input), ..
            } => input.read(cx).value().to_string(),
            _ => self.value.clone(),
        }
    }

    fn change(&self, next: String) -> Action {
        let key = self.key.clone();
        Action::new(move |pane, _| {
            if let Some(field) = pane
                .form
                .as_mut()
                .and_then(|f| f.fields.iter_mut().find(|f| f.key == key))
            {
                field.value = next.clone();
                pane.error = None;
            }
        })
    }

    pub(super) fn view(&self, ui: &Ui) -> Div {
        let label = if self.required {
            format!("{} *", self.label)
        } else {
            self.label.clone()
        };
        let id = format!("field-{}", self.key);
        let disabled = ui.pane.saving;
        let input = match &self.kind {
            Kind::Text {
                input: Some(input), ..
            } => Input::new(input)
                .small()
                .disabled(disabled)
                .aria_label(label.clone())
                .into_any_element(),
            Kind::Area {
                input: Some(input),
                height,
                read_only,
            } => Textarea::new(input)
                .small()
                .readonly(*read_only)
                .disabled(disabled)
                .font_family(ui.cx.theme().mono_font_family.clone())
                .h(px(*height))
                .aria_label(label.clone())
                .into_any_element(),
            Kind::Info => {
                return ui
                    .line(label, self.help.clone())
                    .child(ui.note(self.value.clone()));
            }
            Kind::Button(title, action) => {
                return ui.line(label, self.help.clone()).child(ui.button(
                    id,
                    title.clone(),
                    action.clone(),
                ));
            }
            Kind::Generated => {
                let copy = Action::copy(self.value.clone(), "Copied to clipboard.");
                return ui.line(label.clone(), self.help.clone()).child(
                    ui.button(id, "Copy", copy)
                        .accessibility_label(format!("Copy {label}")),
                );
            }
            Kind::Checkbox => {
                let checked = self.value == "true";
                let change = self.change((!checked).to_string());
                return row()
                    .gap(px(10.))
                    .child(
                        Checkbox::new(id)
                            .small()
                            .checked(checked)
                            .accessibility_label(label.clone())
                            .disabled(ui.busy())
                            .on_change(
                                ui.cx
                                    .listener(move |pane, _, _, cx| change.invoke(pane, cx)),
                            ),
                    )
                    .child(ui.line(label, self.help.clone()));
            }
            Kind::Toggle => {
                let on = self.value == "true";
                return ui.line(label.clone(), self.help.clone()).child(ui.toggle(
                    id,
                    label,
                    on,
                    self.change((!on).to_string()),
                ));
            }
            Kind::Choice(choices) => {
                let current = choices
                    .iter()
                    .find(|(code, _)| code == &self.value)
                    .map(|(_, title)| title.clone())
                    .unwrap_or_else(|| "Choose…".into());
                let items = choices
                    .iter()
                    .map(|(code, title)| {
                        (
                            title.clone(),
                            code == &self.value,
                            self.change(code.clone()),
                        )
                    })
                    .collect();
                let accessible = format!("{label}, {current}");
                return ui
                    .line(label, self.help.clone())
                    .child(ui.named_menu(id, current, accessible, items));
            }
            _ => unreachable!("inputs are mounted before rendering"),
        };
        column()
            .gap(px(5.))
            .child(label)
            .child(input)
            .when(!self.help.is_empty(), |col| {
                col.child(ui.note(self.help.clone()))
            })
    }
}
