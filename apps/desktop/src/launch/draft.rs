use super::{Existing, Identity, Target, files::StagedFile};
use crate::{drafts::Drafts, profile::ServerState};
use desktop_projects::{ProjectPreferences, Selection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LaunchDraft {
    pub text: String,
    pub files: Vec<StagedFile>,
    project: Option<Selection>,
    model: Option<(String, String)>,
    parameters: BTreeMap<String, String>,
    identity: Identity,
}

pub(super) struct ActiveDraft {
    pub machine: String,
    pub store: Drafts,
    pub target: Target,
    pub preferred: Option<(String, String)>,
    pub parameters: BTreeMap<String, String>,
    pub files: Vec<StagedFile>,
    pub identity: Identity,
}

impl ActiveDraft {
    pub fn restore(
        machine: String,
        store: Drafts,
        state: &ServerState,
        existing: Option<Existing>,
        preferences: Option<&ProjectPreferences>,
    ) -> (Self, String) {
        let pane = existing.as_ref().map(|tab| tab.pane.as_str());
        let mut saved = store.launcher(&machine, pane);
        let target = match (existing, saved.as_mut()) {
            (Some(tab), _) => Target::Pane(tab),
            (None, Some(draft)) => Target::selected(draft.project.take()),
            (None, None) => Target::selected(
                preferences
                    .and_then(|prefs| prefs.last_selection(&machine))
                    .cloned(),
            ),
        };
        let saved = saved.unwrap_or_default();
        let draft = Self {
            machine,
            store,
            target,
            preferred: saved.model.or_else(|| state.preferred_model.clone()),
            parameters: saved.parameters,
            files: saved.files,
            identity: saved.identity,
        };
        (draft, saved.text)
    }

    pub fn retarget(&mut self, next: Target, text: &str) {
        let changed = self.target.selection() != next.selection();
        if !self.target.same_destination(&next) {
            self.identity = Identity::default();
        }
        self.target = next;
        if changed {
            self.save(text);
        }
    }

    pub fn save(&self, text: &str) {
        let draft = (!text.is_empty()
            || !self.files.is_empty()
            || self.target.selection().is_some()
            || !self.parameters.is_empty())
        .then(|| LaunchDraft {
            text: text.to_owned(),
            files: self.files.clone(),
            project: self.target.selection().cloned(),
            model: self.preferred.clone(),
            parameters: self.parameters.clone(),
            identity: self.identity.clone(),
        });
        self.store
            .save_launcher(&self.machine, self.target.pane(), draft);
    }
}
