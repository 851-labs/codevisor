use crate::{
    api::Api,
    catalog::{Account, Profile, Vendor},
    fields::{Invalid, Kind, Value, Values},
    operation::{Done, Save},
    sandbox_api::Source,
};
use anyhow::Result;
use std::sync::Arc;

const KEY: &str = "password";
const ORCHARD: &str = "tart-orchard";

#[derive(Clone)]
pub(crate) struct ProfilePassword(Arc<Profile>);

impl ProfilePassword {
    pub fn existing(vendor: &Vendor, account: &Account, profile: Option<&Profile>) -> Option<Self> {
        let profile = profile?;
        if vendor.id != ORCHARD
            || account.provider != ORCHARD
            || profile.provider != ORCHARD
            || profile.account_id.as_ref() != Some(&account.id)
            || profile.source != Source::Server
            || account.source != Source::Server
        {
            return None;
        }
        let mut fields = vendor.profile_fields.iter().filter(|f| f.key == KEY);
        let field = fields.next()?;
        (fields.next().is_none()
            && field.kind == Kind::String
            && field.text_input()
            && field.visible_when.is_none()
            && field.replaced_by.is_none())
        .then(|| Self(Arc::new(profile.clone())))
    }

    pub fn saved(&self, key: &str) -> bool {
        key == KEY
            && matches!(self.0.values.get(KEY), Some(Value::Text(value)) if !value.trim().is_empty())
    }

    pub fn retain(&self, values: &mut Values) {
        if self.saved(KEY) && !values.contains_key(KEY) {
            values.insert(KEY.into(), self.0.values[KEY].clone());
        }
    }

    pub fn accepted(&mut self, next: &Profile) {
        if self.matches(next) {
            self.0 = Arc::new(next.clone());
        }
    }

    fn matches(&self, next: &Profile) -> bool {
        self.0.id == next.id
            && self.0.provider == next.provider
            && self.0.account_id == next.account_id
            && self.0.source == next.source
    }

    pub fn current(&self, profiles: &[Profile]) -> bool {
        let mut matching = profiles.iter().filter(|profile| profile.id == self.0.id);
        matching.next() == Some(self.0.as_ref()) && matching.next().is_none()
    }

    pub fn confirmed(&self, save: &Save, profile: &Profile) -> bool {
        self.matches(profile)
            && save
                .values
                .get(KEY)
                .is_none_or(|value| profile.values.get(KEY) == Some(value))
    }

    pub async fn check(&self, api: &Api, source: Source, save: &Save) -> Result<Option<Done>> {
        if source == self.0.source
            && save.provider == self.0.provider
            && save.id.as_ref() == Some(&self.0.id)
            && save.account_id == self.0.account_id
            && save.name.is_some()
        {
            let profiles = source.profiles(api).await?;
            if self.current(&profiles) {
                api.server.verify_connection().await?;
                return Ok(None);
            }
        }
        Ok(Some(Done::Refused(Invalid::at(
            "",
            "This profile changed. Reopen it to review its settings before saving.",
        ))))
    }
}
