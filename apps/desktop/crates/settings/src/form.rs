use super::*;
use anyhow::ensure;
use gpui_component::input::{Input, Textarea, TextareaState};
use std::collections::BTreeMap;

pub(super) struct Values(pub BTreeMap<String, String>);

impl Values {
    pub fn raw(&self, key: &str) -> &str {
        self.0.get(key).map(String::as_str).unwrap_or_default()
    }
    pub fn text(&self, key: &str) -> &str {
        self.raw(key).trim()
    }
    pub fn checked(&self, key: &str) -> bool {
        self.text(key) == "true"
    }
    pub fn optional(&self, key: &str) -> Option<&str> {
        let value = self.text(key);
        (!value.is_empty()).then_some(value)
    }
}

enum Kind {
    Text {
        masked: bool,
        input: Option<Entity<InputState>>,
    },
    Area {
        height: f32,
        input: Option<Entity<TextareaState>>,
    },
    Toggle,
    Choice(Vec<(String, String)>),
}

pub(super) struct Field {
    key: String,
    label: String,
    help: String,
    hint: String,
    value: String,
    required: bool,
    condition: Option<(String, String, bool)>,
    kind: Kind,
}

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
            input: None,
        };
        self
    }
    pub fn toggle(mut self, on: bool) -> Self {
        self.value = on.to_string();
        self.kind = Kind::Toggle;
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
    fn mount(&mut self, window: &mut Window, cx: &mut Context<SettingsPane>, watch: bool) {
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
                *input = Some(cx.new(|cx| {
                    TextareaState::new(window, cx)
                        .rows(6)
                        .placeholder(self.hint.clone())
                        .default_value(std::mem::take(&mut self.value))
                }));
            }
            _ => (),
        }
    }
    fn read(&self, cx: &App) -> String {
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

    fn view(&self, ui: &Ui) -> Div {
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
            } => Textarea::new(input)
                .small()
                .disabled(disabled)
                .h(px(*height))
                .aria_label(label.clone())
                .into_any_element(),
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
                return ui
                    .line(label, self.help.clone())
                    .child(ui.menu(id, current, items));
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

type Submit = dyn Fn(&Values) -> Result<Action>;

pub(super) struct Form {
    pub title: String,
    submit_label: String,
    pub fields: Vec<Field>,
    note: String,
    extras: Vec<(String, Action)>,
    submit: Box<Submit>,
    pub cancel: Option<Call>,
    pub poll: Option<Task<()>>,
}

impl Form {
    pub fn new(
        title: impl Into<String>,
        submit_label: impl Into<String>,
        submit: impl Fn(&Values) -> Result<Action> + 'static,
    ) -> Self {
        Self {
            title: title.into(),
            submit_label: submit_label.into(),
            fields: vec![],
            note: String::new(),
            extras: vec![],
            submit: Box::new(submit),
            cancel: None,
            poll: None,
        }
    }
    pub fn field(mut self, field: Field) -> Self {
        self.fields.push(field);
        self
    }
    pub fn note(mut self, note: impl Into<String>) -> Self {
        self.note = note.into();
        self
    }
    pub fn extra(mut self, label: impl Into<String>, action: Action) -> Self {
        self.extras.push((label.into(), action));
        self
    }
    pub fn cancel(mut self, action: Call) -> Self {
        self.cancel = Some(action);
        self
    }

    pub fn mount(&mut self, window: &mut Window, cx: &mut Context<SettingsPane>) {
        let watch: Vec<_> = self
            .fields
            .iter()
            .filter_map(|field| field.condition.as_ref().map(|(k, ..)| k.clone()))
            .collect();
        for field in &mut self.fields {
            field.mount(window, cx, watch.contains(&field.key));
        }
    }

    pub fn initial_focus(&self, cx: &App) -> Option<FocusHandle> {
        self.fields
            .iter()
            .filter(|f| self.visible(f, cx))
            .find_map(|field| match &field.kind {
                Kind::Text {
                    input: Some(input), ..
                } => Some(input.focus_handle(cx)),
                Kind::Area {
                    input: Some(input), ..
                } => Some(input.focus_handle(cx)),
                _ => None,
            })
    }

    fn visible(&self, field: &Field, cx: &App) -> bool {
        let Some((key, value, equal)) = &field.condition else {
            return true;
        };
        self.fields
            .iter()
            .find(|f| &f.key == key)
            .is_some_and(|f| (f.read(cx) == *value) == *equal)
    }

    fn action(&self, cx: &App) -> Result<Action> {
        let mut data = BTreeMap::new();
        for field in self.fields.iter().filter(|f| self.visible(f, cx)) {
            let value = field.read(cx);
            ensure!(
                !field.required || !value.trim().is_empty(),
                "{} is required.",
                field.label
            );
            data.insert(field.key.clone(), value);
        }
        (self.submit)(&Values(data))
    }

    pub fn body(&self, ui: &Ui) -> Div {
        let rows: Vec<_> = self
            .fields
            .iter()
            .filter(|field| self.visible(field, ui.cx))
            .map(|field| field.view(ui))
            .collect();
        ui.stack()
            .when(!self.note.is_empty(), |col| {
                col.child(div().child(self.note.clone()))
            })
            .when(!rows.is_empty(), |col| col.child(ui.section("", rows)))
            .when(!self.extras.is_empty(), |col| {
                col.child(ui.actions().children(self.extras.iter().enumerate().map(
                    |(i, (label, action))| {
                        ui.button(format!("extra-{i}"), label.clone(), action.clone())
                    },
                )))
            })
    }

    pub fn footer(&self, ui: &Ui) -> Div {
        ui.actions()
            .px(px(18.))
            .py(px(10.))
            .border_t_1()
            .border_color(ui.cx.theme().border)
            .child(ui.button("cancel-form", "Cancel", Action::new(SettingsPane::dismiss)))
            .child(
                ui.button(
                    "submit-form",
                    self.submit_label.clone(),
                    Action::new(SettingsPane::submit),
                )
                .primary()
                .loading(ui.pane.saving),
            )
    }
}

impl SettingsPane {
    pub(super) fn submit(&mut self, cx: &mut Context<Self>) {
        if self.saving || self.confirmation.is_some() {
            return;
        }
        let Some(form) = &self.form else {
            return;
        };
        match form.action(cx) {
            Ok(action) => action.invoke(self, cx),
            Err(error) => self.error = Some(error.to_string()),
        }
        cx.notify();
    }
}

impl Form {
    pub fn text(&self, key: &str, cx: &App) -> Option<String> {
        self.fields
            .iter()
            .find(|f| f.key == key)
            .map(|f| f.read(cx))
    }

    pub fn select(&mut self, key: &str, value: &str) {
        if let Some(field) = self.fields.iter_mut().find(|f| f.key == key)
            && let Kind::Choice(choices) = &field.kind
            && choices.iter().any(|(id, _)| id == value)
        {
            field.value = value.into();
        }
    }
}
