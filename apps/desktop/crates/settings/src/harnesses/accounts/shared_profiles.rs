use super::*;
use anyhow::{Context as _, ensure};
use credentials::{Change, Document, Revision, Source};
use serde::Serialize;
use std::collections::HashSet;
use uuid::Uuid;

pub(super) const DEFAULT: &str = "default";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SharedProfiles {
    pub profiles: Vec<Profile>,
    pub active_profile_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    pub id: String,
    pub label: String,
}

#[derive(Clone)]
pub(super) struct Selection {
    profiles: Revision,
    keys: Revision,
}

#[derive(Clone)]
pub(super) enum Edit {
    Create { id: String, label: String },
    Rename(String, String),
    Select(String),
    Remove(String),
}

impl Edit {
    pub fn create(label: &str) -> Self {
        Self::Create {
            id: format!("shared-{}", Uuid::new_v4()),
            label: label.into(),
        }
    }
}

impl SharedProfiles {
    pub fn load(document: &Document) -> Result<Self> {
        let Some(text) = document.content(&Source::Profiles)? else {
            return Ok(Self {
                profiles: vec![],
                active_profile_id: DEFAULT.into(),
            });
        };
        Self::parse(text)
    }

    fn parse(text: &str) -> Result<Self> {
        let list: Self = serde_json::from_str(text)?;
        let mut seen = HashSet::new();
        for profile in &list.profiles {
            let id = profile
                .id
                .strip_prefix("shared-")
                .context("Invalid profile ID")?;
            ensure!(
                Uuid::try_parse(id).is_ok_and(|uuid| uuid.to_string() == id)
                    && !profile.label.trim().is_empty()
                    && seen.insert(&profile.id),
                "Invalid shared profile"
            );
        }
        ensure!(
            list.active_profile_id == DEFAULT || seen.contains(&list.active_profile_id),
            "Invalid active profile"
        );
        Ok(list)
    }

    fn apply(&mut self, edit: &Edit) -> Result<Option<Change>> {
        match edit {
            Edit::Create { id, label } => {
                let label = label.trim();
                ensure!(
                    !label.is_empty() && !self.profiles.iter().any(|p| &p.id == id),
                    "Invalid profile"
                );
                self.profiles.push(Profile {
                    id: id.clone(),
                    label: label.into(),
                });
                self.active_profile_id = id.clone();
                return Ok(Some(Change::put(Source::Profile(id.clone()), "{}".into())));
            }
            Edit::Rename(id, label) => {
                let label = label.trim();
                ensure!(!label.is_empty(), "Name required");
                let profile = self
                    .profiles
                    .iter_mut()
                    .find(|p| &p.id == id)
                    .context("Unknown profile")?;
                profile.label = label.into();
            }
            Edit::Select(id) => {
                ensure!(
                    id == DEFAULT || self.profiles.iter().any(|p| &p.id == id),
                    "Unknown profile"
                );
                self.active_profile_id = id.clone();
            }
            Edit::Remove(id) => {
                let index = self
                    .profiles
                    .iter()
                    .position(|p| &p.id == id)
                    .context("Unknown profile")?;
                self.profiles.remove(index);
                if self.active_profile_id == *id {
                    self.active_profile_id = DEFAULT.into();
                }
                return Ok(Some(Change::remove(Source::Profile(id.clone()))));
            }
        }
        Ok(None)
    }
}

impl Selection {
    pub fn new(document: &Document, id: &str) -> Self {
        Self {
            profiles: document.revision(Source::Profiles),
            keys: document.revision(Source::providers(Some(id))),
        }
    }

    pub fn action(&self, host: &Host, edit: Edit) -> Action {
        let mut versions = vec![self.profiles.clone()];
        match &edit {
            Edit::Create { id, .. } => {
                versions.push(Revision::absent(Source::Profile(id.clone())));
            }
            Edit::Remove(_) => versions.push(self.keys.clone()),
            _ => (),
        }
        Document::edit(host, versions, move |document| {
            let mut list = SharedProfiles::load(document)?;
            let keys = list.apply(&edit)?;
            let mut changes = vec![Change::put(Source::Profiles, serde_json::to_string(&list)?)];
            changes.extend(keys);
            Ok(changes)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: &str = "shared-01234567-89ab-cdef-0123-456789abcdef";

    #[test]
    fn creating_renaming_selecting_and_deleting_a_shared_profile_keeps_default_intact() {
        let mut list = SharedProfiles::load(&credentials::fixture(&[])).unwrap();
        assert_eq!(list.active_profile_id, DEFAULT);
        let create = Edit::Create {
            id: WORK.into(),
            label: " Work ".into(),
        };
        assert!(list.apply(&create).unwrap().is_some());
        assert_eq!(list.active_profile_id, WORK);
        assert_eq!(list.profiles[0].label, "Work");
        assert!(list.apply(&create).is_err());
        assert!(
            list.apply(&Edit::Rename(WORK.into(), "Company".into()))
                .unwrap()
                .is_none()
        );
        assert_eq!(list.profiles[0].label, "Company");
        assert!(list.apply(&Edit::Select(DEFAULT.into())).unwrap().is_none());
        assert_eq!(list.active_profile_id, DEFAULT);
        assert!(list.apply(&Edit::Select(WORK.into())).unwrap().is_none());
        assert!(list.apply(&Edit::Remove(WORK.into())).unwrap().is_some());
        assert_eq!(list.active_profile_id, DEFAULT);
        assert!(list.profiles.is_empty());
        assert!(list.apply(&Edit::Select(WORK.into())).is_err());
        assert!(list.apply(&Edit::Remove(DEFAULT.into())).is_err());
        assert!(
            list.apply(&Edit::Rename(DEFAULT.into(), "Mine".into()))
                .is_err()
        );
    }

    #[test]
    fn the_profile_index_must_match_the_server_format_and_reference_an_existing_selection() {
        let item = json!({"id":WORK,"label":"Work"});
        let valid = json!({"profiles":[item],"activeProfileId":WORK});
        let doc = credentials::fixture(&[("profiles:opencode", &valid.to_string())]);
        assert_eq!(profiles::Profiles::shared(&doc).unwrap().id(), Some(WORK));
        for invalid in [
            json!({"profiles":[],"activeProfileId":WORK}),
            json!({"profiles":[item,item],"activeProfileId":"default"}),
            json!({"profiles":[{"id":"../other","label":"Work"}],"activeProfileId":"default"}),
            json!({"profiles":[{"id":WORK,"label":" "}],"activeProfileId":"default"}),
            json!({"profiles":[{"id":"default","label":"Extra"}],"activeProfileId":"default"}),
        ] {
            assert!(SharedProfiles::parse(&invalid.to_string()).is_err());
        }
    }
}
