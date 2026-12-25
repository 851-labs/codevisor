mod field;
#[cfg(test)]
mod tests;

use super::*;
use gpui_component::input::TextareaState;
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
        read_only: bool,
        input: Option<Entity<TextareaState>>,
    },
    Toggle,
    Checkbox,
    Generated,
    Info,
    Button(String, Action),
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

type Submit = dyn Fn(&Values) -> Result<Action>;
type Primary = dyn Fn(&Values) -> Option<String>;
type UrlHandler = dyn Fn(&str) -> Option<Action>;

pub(super) struct Form {
    pub title: String,
    submit_label: String,
    pub fields: Vec<Field>,
    step_fields: Option<Vec<String>>,
    require_complete: bool,
    focus_key: Option<String>,
    note: String,
    extras: Vec<(String, Action)>,
    submit: Box<Submit>,
    primary: Option<Box<Primary>>,
    back: Option<Action>,
    pub cancel: Option<std::pin::Pin<Box<dyn Future<Output = Result<()>> + Send>>>,
    pub poll: Option<Task<()>>,
    pub on_url: Option<Box<UrlHandler>>,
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
            step_fields: None,
            require_complete: false,
            focus_key: None,
            note: String::new(),
            extras: vec![],
            submit: Box::new(submit),
            primary: None,
            back: None,
            cancel: None,
            poll: None,
            on_url: None,
        }
    }
    pub fn field(mut self, field: Field) -> Self {
        self.fields.push(field);
        self
    }
    pub fn require_complete(mut self) -> Self {
        self.require_complete = true;
        self
    }
    pub fn append(&mut self, field: Field) {
        self.focus(&field.key);
        self.fields.push(field);
    }
    pub fn focus(&mut self, key: &str) {
        self.focus_key = Some(key.to_owned());
    }
    pub fn step(mut self, keys: Vec<String>) -> Self {
        self.step_fields = Some(keys);
        self.require_complete()
    }
    pub fn note(mut self, note: impl Into<String>) -> Self {
        self.note = note.into();
        self
    }
    pub fn extra(mut self, label: impl Into<String>, action: Action) -> Self {
        self.extras.push((label.into(), action));
        self
    }
    pub fn primary(mut self, label: impl Fn(&Values) -> Option<String> + 'static) -> Self {
        self.primary = Some(Box::new(label));
        self
    }
    pub fn back(mut self, action: Action) -> Self {
        self.back = Some(action);
        self
    }
    fn selection_action(&self) -> Option<(&'static str, Action)> {
        let mut choices = self
            .fields
            .iter()
            .filter(|f| matches!(f.kind, Kind::Checkbox))
            .peekable();
        choices.peek()?;
        let select = choices.any(|f| f.value != "true");
        let label = if select { "Select All" } else { "Deselect All" };
        let action = Action::new(move |pane, _| {
            if let Some(form) = pane.form.as_mut() {
                for field in &mut form.fields {
                    if matches!(field.kind, Kind::Checkbox) {
                        field.value = select.to_string();
                    }
                }
                pane.error = None;
            }
        });
        Some((label, action))
    }
    pub fn cancel(mut self, work: impl Future<Output = Result<()>> + Send + 'static) -> Self {
        self.cancel = Some(Box::pin(work));
        self
    }

    pub fn mount(&mut self, window: &mut Window, cx: &mut Context<SettingsPane>) {
        let watch: Vec<_> = self
            .fields
            .iter()
            .filter_map(|field| field.condition.as_ref().map(|(k, ..)| k.clone()))
            .collect();
        for field in &mut self.fields {
            field.mount(
                window,
                cx,
                self.primary.is_some() || self.require_complete || watch.contains(&field.key),
            );
        }
        if let Some(key) = self.focus_key.take()
            && let Some(field) = self.fields.iter().find(|field| field.key == key)
            && let Kind::Text {
                input: Some(input), ..
            } = &field.kind
        {
            window.focus(&input.focus_handle(cx), cx);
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
                    read_only: false,
                    input: Some(input),
                    ..
                } => Some(input.focus_handle(cx)),
                _ => None,
            })
    }

    fn visible(&self, field: &Field, cx: &App) -> bool {
        self.in_step(field) && self.applies(field, &|parent| parent.read(cx))
    }

    fn in_step(&self, field: &Field) -> bool {
        self.step_fields
            .as_ref()
            .is_none_or(|keys| keys.contains(&field.key))
    }

    fn applies<'a>(&'a self, mut field: &'a Field, read: &impl Fn(&Field) -> String) -> bool {
        for _ in 0..=self.fields.len() {
            let Some((key, value, equal)) = &field.condition else {
                return true;
            };
            let Some(parent) = self.fields.iter().find(|f| &f.key == key) else {
                return false;
            };
            if (read(parent) == *value) != *equal {
                return false;
            }
            field = parent;
        }
        false
    }

    pub fn values(&self, cx: &App) -> Values {
        self.collect(|field| field.read(cx))
    }

    fn collect(&self, read: impl Fn(&Field) -> String) -> Values {
        let mut data = BTreeMap::new();
        for field in self.fields.iter().filter(|f| self.applies(f, &read)) {
            if !matches!(
                field.kind,
                Kind::Info
                    | Kind::Button(..)
                    | Kind::Area {
                        read_only: true,
                        ..
                    }
            ) {
                data.insert(field.key.clone(), read(field));
            }
        }
        Values(data)
    }

    fn missing(&self, values: &Values) -> Option<&Field> {
        self.fields.iter().find(|f| {
            f.required
                && self.in_step(f)
                && values.0.contains_key(&f.key)
                && values.text(&f.key).is_empty()
        })
    }

    pub fn action(&self, values: &Values) -> Result<Action> {
        if let Some(field) = self.missing(values) {
            anyhow::bail!("{} is required.", field.label);
        }
        (self.submit)(values)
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
            .when_some(self.selection_action(), |col, (label, action)| {
                col.child(
                    ui.actions()
                        .child(ui.button("toggle-selection", label, action).ghost()),
                )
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
        let values = (self.primary.is_some() || self.require_complete).then(|| self.values(ui.cx));
        let primary = self
            .primary
            .as_ref()
            .zip(values.as_ref())
            .map(|(label, values)| label(values));
        let disabled = matches!(primary, Some(None))
            || (self.require_complete
                && values.as_ref().is_some_and(|v| self.missing(v).is_some()));
        let label = primary
            .flatten()
            .unwrap_or_else(|| self.submit_label.clone());
        ui.actions()
            .px(px(18.))
            .py(px(10.))
            .border_t_1()
            .border_color(ui.cx.theme().border)
            .when_some(self.back.clone(), |bar, back| {
                bar.child(ui.button("back-form", "Back", back))
                    .child(div().flex_1())
            })
            .child(ui.button("cancel-form", "Cancel", Action::new(SettingsPane::dismiss)))
            .child(
                ui.button("submit-form", label, Action::new(SettingsPane::submit))
                    .primary()
                    .disabled(ui.busy() || disabled)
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
        let values = form.values(cx);
        if form
            .primary
            .as_ref()
            .is_some_and(|label| label(&values).is_none())
        {
            return;
        }
        match form.action(&values) {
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

    pub fn suggest(&mut self, key: &str, value: String, cx: &App) {
        if let Some(field) = self.fields.iter_mut().find(|f| f.key == key)
            && field.read(cx).trim().is_empty()
            && let Kind::Text {
                input,
                masked: false,
            } = &mut field.kind
        {
            field.value = value;
            *input = None;
        }
    }
}
