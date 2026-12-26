use super::{Editor, Options, Profile, Target, Values, Vendor, initial_values};
use std::rc::Rc;

#[derive(PartialEq, Eq)]
pub(crate) enum OptionLoad {
    Loading,
    Ready,
    Unavailable,
}

impl Editor {
    pub(crate) fn fit_profile(
        &mut self,
        vendor: &Vendor,
        profile: Option<&Profile>,
        options: &Options,
    ) {
        let empty = Values::new();
        let values = profile.map(|profile| &profile.values).unwrap_or(&empty);
        let mut baseline = initial_values(&vendor.profile_fields, values);
        self.fields.truncate(1);
        for mut field in vendor.profile_fields.iter().cloned() {
            let key = field.key.clone();
            let changed = self.draft.get(&key) != self.saved.get(&key);
            if changed {
                field.clone().fit(&mut baseline, values, options);
                field.fit(&mut self.draft, values, options);
            } else {
                field.fit(&mut baseline, values, options);
                Self::copy_value(&key, &baseline, &mut self.draft);
            }
            Self::copy_value(&key, &baseline, &mut self.saved);
            if !field.text_input() {
                self.inputs.remove(&key);
            }
            self.fields.push(field);
        }
        self.choices_revision = Rc::new(());
        self.option_load = OptionLoad::Ready;
    }

    fn copy_value(key: &str, values: &Values, target: &mut Values) {
        match values.get(key) {
            Some(value) => {
                target.insert(key.into(), value.clone());
            }
            None => {
                target.remove(key);
            }
        }
    }

    pub(crate) fn new_profile(&self) -> bool {
        matches!(self.target, Target::Profile { id: None, .. })
    }
}
