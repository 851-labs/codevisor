use std::collections::HashSet;

use crate::{
    Setting,
    config::{Catalog, Configuration, Modes},
};

use super::{Model, preferences::ModelKey};
use desktop_ui::choices::search_key;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PickerKind {
    Models,
    Parameters,
    Modes,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickerEvent {
    Model(Model),
    Setting { id: String, value: String },
    Mode(String),
    Manage(Option<String>),
    Dismiss,
}

#[derive(PartialEq, Eq)]
pub struct PickerMenu {
    pub(super) kind: PickerKind,
    pub(super) manage_harnesses: bool,
    pub(super) rows: Vec<Row>,
}

#[derive(PartialEq, Eq)]
pub(super) struct Row {
    pub action: PickerEvent,
    pub title: String,
    pub group: String,
    pub detail: String,
    pub search: String,
    pub selected: bool,
    pub key: Option<ModelKey>,
}

pub(crate) struct ActiveHarness<'a> {
    pub id: &'a str,
    pub account: Option<&'a str>,
    pub config: &'a Configuration,
    pub can_switch: bool,
}

impl Catalog {
    pub fn model_menu(&self, selected: Option<&Model>) -> PickerMenu {
        self.models_for(selected, None)
    }

    pub(crate) fn chat_menu(&self, active: ActiveHarness<'_>) -> PickerMenu {
        let selected = active
            .config
            .model()
            .and_then(|setting| Model::from_setting(active.id, setting, &setting.current_value));
        self.models_for(selected.as_ref(), Some(active))
    }

    fn models_for(
        &self,
        selected: Option<&Model>,
        active: Option<ActiveHarness<'_>>,
    ) -> PickerMenu {
        let mut menu = PickerMenu::empty(PickerKind::Models);
        let mut seen = HashSet::new();
        let can_switch = active.as_ref().is_none_or(|a| a.can_switch);
        for cap in &self.harnesses {
            let harness = &cap.harness;
            let current = active.as_ref().filter(|a| a.id == harness.id);
            if current.is_none() && !can_switch {
                continue;
            }
            if !harness.available() && can_switch {
                continue;
            }
            let first = menu.rows.len();
            let setting = match current {
                Some(active) => active.config.model(),
                None => cap.model(),
            };
            if let Some(setting) = setting {
                menu.add_models(&harness.id, &harness.name, setting, selected, &mut seen);
            } else if can_switch && cap.model().is_none() && cap.offers_models() {
                let model = cap.harness_default();
                let chosen = current.is_some() || selected == Some(&model);
                if seen.insert(ModelKey::from(&model)) {
                    menu.rows
                        .push(Row::model(model, &harness.name, "Default", chosen));
                }
            }
            if let Some(account) = harness.account_label(current.and_then(|a| a.account)) {
                let keyword = search_key(account);
                for row in &mut menu.rows[first..] {
                    row.search.push(' ');
                    row.search.push_str(&keyword);
                }
            }
        }
        if let Some(active) = active
            && self.capability(active.id).is_none()
            && let Some(setting) = active.config.model()
        {
            menu.add_models(active.id, active.id, setting, selected, &mut seen);
        }
        if can_switch {
            menu.add_sign_ins(self);
        }
        menu
    }
}

impl PickerMenu {
    fn add_sign_ins(&mut self, catalog: &Catalog) {
        let mut shown: HashSet<_> = catalog
            .harnesses
            .iter()
            .filter(|cap| cap.offers_models())
            .map(|cap| &cap.harness.id)
            .collect();
        for harness in catalog.harnesses.iter().map(|cap| &cap.harness) {
            if harness.needs_sign_in() && shown.insert(&harness.id) {
                self.rows.push(Row::new(
                    format!("Sign in to use {}…", harness.name),
                    &harness.name,
                    "",
                    &harness.id,
                    PickerEvent::Manage(Some(harness.id.clone())),
                    false,
                ));
            }
        }
    }

    pub fn for_managed_harness(mut self, harness: &str) -> Self {
        self.manage_harnesses = false;
        self.rows.retain(
            |row| matches!(&row.action, PickerEvent::Model(model) if model.harness == harness),
        );
        self
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub fn settings(kind: PickerKind, options: &[Setting]) -> Self {
        let mut menu = Self::empty(kind);
        let mut seen = HashSet::new();
        for setting in options {
            let included = match kind {
                PickerKind::Parameters => setting.parameter(),
                PickerKind::Modes => setting.mode(),
                PickerKind::Models => false,
            };
            if !included {
                continue;
            }
            for choice in &setting.options {
                if !seen.insert((&setting.id, &choice.value)) {
                    continue;
                }
                let action = PickerEvent::Setting {
                    id: setting.id.clone(),
                    value: choice.value.clone(),
                };
                menu.rows.push(Row::new(
                    choice.name.clone(),
                    &setting.name,
                    &choice.group,
                    &format!("{} {} {}", setting.id, setting.category, choice.value),
                    action,
                    setting.current_value == choice.value,
                ));
            }
        }
        menu
    }

    pub(crate) fn modes(modes: &Modes) -> Self {
        let mut menu = Self::empty(PickerKind::Modes);
        let mut seen = HashSet::new();
        for mode in &modes.available_modes {
            if !seen.insert(&mode.id) {
                continue;
            }
            menu.rows.push(Row::new(
                mode.name.clone(),
                "Mode",
                "",
                &mode.id,
                PickerEvent::Mode(mode.id.clone()),
                mode.id == modes.current_mode_id,
            ));
        }
        menu
    }

    fn empty(kind: PickerKind) -> Self {
        Self {
            kind,
            manage_harnesses: kind == PickerKind::Models,
            rows: Vec::new(),
        }
    }

    fn add_models(
        &mut self,
        harness: &str,
        group: &str,
        setting: &Setting,
        selected: Option<&Model>,
        seen: &mut HashSet<ModelKey>,
    ) {
        for choice in &setting.options {
            if choice.value.is_empty() {
                continue;
            }
            let model = Model::new(harness, setting, choice);
            if seen.insert(ModelKey::from(&model)) {
                let chosen =
                    selected.is_some_and(|m| m.harness == harness && m.value == model.value);
                self.rows
                    .push(Row::model(model, group, &choice.group, chosen));
            }
        }
    }
}

impl Row {
    pub fn same_group(&self, other: &Self) -> bool {
        match (&self.action, &other.action) {
            (PickerEvent::Model(a), PickerEvent::Model(b)) => a.harness == b.harness,
            (PickerEvent::Setting { id: a, .. }, PickerEvent::Setting { id: b, .. }) => a == b,
            (PickerEvent::Mode(_), PickerEvent::Mode(_)) => true,
            _ => false,
        }
    }

    pub fn same_target(&self, other: &Self) -> bool {
        if self.key.is_some() {
            self.key == other.key
        } else {
            self.action == other.action
        }
    }

    fn model(model: Model, group: &str, detail: &str, selected: bool) -> Self {
        let terms = format!("{} {}", model.harness, model.value);
        Self::new(
            model.name.clone(),
            group,
            detail,
            &terms,
            PickerEvent::Model(model),
            selected,
        )
    }

    fn new(
        title: String,
        group: &str,
        detail: &str,
        keywords: &str,
        action: PickerEvent,
        selected: bool,
    ) -> Self {
        let key = match &action {
            PickerEvent::Model(model) => Some(model.into()),
            _ => None,
        };
        Self {
            search: search_key(&format!("{title} {group} {detail} {keywords}")),
            title,
            group: group.to_owned(),
            detail: detail.to_owned(),
            action,
            selected,
            key,
        }
    }
}
