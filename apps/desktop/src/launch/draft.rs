use super::{Identity, Origin, Target, files::StagedFile, following::FollowUps, pending::Slot};
use crate::{drafts::Drafts, profile::ServerState};
use desktop_chat::composer::QuoteLinks;
use desktop_projects::{MissingCheckout, ProjectDirectory, ProjectPreferences, Selection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LaunchDraft {
    pub text: String,
    #[serde(skip_serializing_if = "FollowUps::is_empty")]
    pub(super) next: FollowUps,
    #[serde(skip_serializing_if = "QuoteLinks::is_implicit")]
    quote_links: QuoteLinks,
    pub files: Vec<StagedFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) expected_files: Option<usize>,
    pub(super) project: Option<Selection>,
    pub(super) missing: Option<MissingCheckout>,
    pub(super) destination: Option<Destination>,
    sandbox: Option<super::sandbox::Plan>,
    model: Option<(String, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prepared_harness: Option<String>,
    follows_model_defaults: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    moved_model: bool,
    parameters: BTreeMap<String, String>,
    pub(super) identity: Identity,
    goal: bool,
    mode: Option<String>,
    efforts: BTreeMap<String, BTreeMap<String, String>>,
}

impl LaunchDraft {
    pub(crate) fn staged_files(&self) -> impl Iterator<Item = &StagedFile> {
        self.files.iter().chain(self.next.staged_files())
    }

    pub(crate) fn has_content(&self) -> bool {
        !self.text.is_empty()
            || !self.next.is_empty()
            || !self.files.is_empty()
            || self.expected_files.is_some()
            || self.goal
            || self.mode.is_some()
            || !self.parameters.is_empty()
            || self.identity.created()
    }

    pub(crate) fn unsent_reservation(&self) -> Option<&str> {
        self.identity
            .reserved()
            .filter(|id| !id.is_empty() && self.has_content())
    }

    pub(crate) fn renew_reservation(&mut self) {
        self.identity = Identity::default();
        self.identity.reserve();
    }

    pub(crate) fn is_reserved_for(&self, session: &str) -> bool {
        !session.is_empty()
            && self
                .pending_session()
                .is_some_and(|id| id.eq_ignore_ascii_case(session))
    }

    pub(crate) fn delivery_pending(&self) -> bool {
        self.identity.created()
    }

    pub(crate) fn follow_up(&self, scope: &str) -> desktop_chat::ComposerDraft {
        let (text, links) = self.next.recover(&self.text, &self.quote_links);
        let files: Vec<_> = self.staged_files().cloned().collect();
        desktop_chat::ComposerDraft::unsent(text, self.goal, &files, scope).with_quote_links(links)
    }

    pub fn pending_session(&self) -> Option<&str> {
        self.identity.pending_session()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Destination {
    pub server: String,
    pub instance: String,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub runner: bool,
    pub name: String,
}

pub(super) struct ActiveDraft {
    pub quote_links: QuoteLinks,
    pub next: FollowUps,
    pub owner: String,
    pub initial: Option<super::RememberedDestination>,
    allow_no_project: bool,
    pub slot: Option<Slot>,
    pub storage: String,
    pub machine: String,
    pub destination: Option<Destination>,
    pub sandbox: Option<super::sandbox::Plan>,
    pub store: Drafts,
    pub target: Target,
    pub preferred: Option<(String, String)>,
    pub prepared_harness: Option<String>,
    follows_model_defaults: bool,
    pub(super) moved_model: bool,
    pub parameters: BTreeMap<String, String>,
    pub files: Vec<StagedFile>,
    pub expected_files: Option<usize>,
    pub identity: Identity,
    pub goal: bool,
    pub mode: Option<String>,
    efforts: BTreeMap<String, BTreeMap<String, String>>,
}

impl ActiveDraft {
    pub fn restore(
        machine: String,
        storage: String,
        store: Drafts,
        state: &ServerState,
        source: impl Into<Origin>,
        preferences: Option<&ProjectPreferences>,
    ) -> (Self, String) {
        let (existing, slot, mut saved) = match source.into() {
            Origin::Normal(existing) => {
                let pane = existing.as_ref().map(|tab| tab.pane.as_str());
                let saved = store.launcher(&storage, pane);
                (existing, None, saved)
            }
            Origin::Pending(slot, saved) => (None, Some(slot), Some(*saved)),
        };
        let target = match (existing, saved.as_mut()) {
            (Some(tab), _) => Target::Pane(tab),
            (None, Some(draft)) => draft
                .missing
                .take()
                .map_or_else(|| Target::selected(draft.project.take()), Target::Missing),
            (None, None) => Target::selected(
                preferences
                    .and_then(|prefs| prefs.last_selection(&machine))
                    .cloned(),
            ),
        };
        let initial = if saved.is_none() && target.pane().is_none() {
            state.new_chat_destination.clone()
        } else {
            None
        };
        let saved = saved.unwrap_or_default();
        let home = target.pane().is_none();
        let allow_no_project =
            home && slot.is_none() && saved.pending_session().is_none() && !saved.has_content();
        let destination = saved.destination.filter(|_| home);
        let draft = Self {
            quote_links: saved.quote_links,
            next: saved.next,
            machine: destination
                .as_ref()
                .map_or_else(|| machine.clone(), |dest| dest.server.clone()),
            owner: machine,
            initial,
            allow_no_project,
            slot,
            storage,
            destination,
            sandbox: saved.sandbox.filter(|_| home),
            store,
            target,
            follows_model_defaults: saved.follows_model_defaults
                || (saved.model.is_none() && saved.parameters.is_empty()),
            moved_model: saved.moved_model,
            preferred: saved.model.or_else(|| {
                state
                    .preferred_model
                    .clone()
                    .filter(|_| saved.prepared_harness.is_none())
            }),
            prepared_harness: saved.prepared_harness,
            parameters: saved.parameters,
            files: saved.files,
            expected_files: saved.expected_files,
            identity: saved.identity,
            goal: saved.goal,
            mode: saved.mode,
            efforts: saved.efforts,
        };
        (draft, saved.text)
    }

    pub fn harness(&self) -> Option<&str> {
        self.preferred
            .as_ref()
            .map(|key| key.0.as_str())
            .or(self.prepared_harness.as_deref())
    }

    pub fn keep_model(&mut self) {
        self.follows_model_defaults = false;
        self.moved_model = false;
    }

    pub fn machine_changed(&mut self) {
        self.moved_model = self.target.pane().is_none() && self.slot.is_none();
    }

    pub fn resolve_machine_default(
        &mut self,
        catalog: &super::Catalog,
        preferred: Option<&(String, String)>,
    ) -> bool {
        if !std::mem::take(&mut self.moved_model)
            || self.goal
            || self.prepared_harness.is_some()
            || self.mode.is_some()
            || self.target.pane().is_some()
            || self.slot.is_some()
            || self.identity.pending_session().is_some()
        {
            return false;
        }
        let Some(preferred) = preferred else {
            return false;
        };
        let carried = self.preferred.as_ref().map(|key| key.0.as_str());
        if !catalog.can_restore_on_switch(carried, preferred) {
            return false;
        }
        self.preferred = Some(preferred.clone());
        self.follows_model_defaults = true;
        self.parameters.clear();
        true
    }

    fn follows_defaults(&self, text: &str) -> bool {
        self.follows_model_defaults
            && self.slot.is_none()
            && self.target.pane().is_none()
            && self.target.missing().is_none()
            && self.initial.is_none()
            && self.sandbox.is_none()
            && self.identity.pending_session().is_none()
            && !self.goal
            && self.mode.is_none()
            && self.files.is_empty()
            && self.next.is_empty()
            && text.is_empty()
    }

    pub fn follows_project(&self, previous: Option<&Selection>, text: &str) -> bool {
        self.follows_defaults(text)
            && self.target.selection() == previous
            && self
                .saved()
                .is_none_or(|draft| draft.text.is_empty() && draft.expected_files.is_none())
    }

    pub fn inherit_model(&mut self, key: &(String, String), text: &str) -> bool {
        if !self.follows_defaults(text)
            || self.destination.is_some()
            || self.prepared_harness.is_some()
        {
            return false;
        }
        self.preferred = Some(key.clone());
        self.parameters.clear();
        self.save(text);
        true
    }

    pub fn previous_effort(&self) -> Option<&str> {
        let (harness, model) = self.preferred.as_ref()?;
        self.efforts.get(harness)?.get(model).map(String::as_str)
    }

    pub fn remember_effort(&mut self, value: &str) {
        let Some((harness, model)) = &self.preferred else {
            return;
        };
        self.efforts
            .entry(harness.clone())
            .or_default()
            .insert(model.clone(), value.to_owned());
    }

    pub(super) fn directory_target(
        &self,
        selection: Selection,
        directory: Option<ProjectDirectory>,
        editing: bool,
    ) -> Target {
        if directory.is_none()
            && self.allow_no_project
            && self.sandbox.is_none()
            && self.target.pending()
            && !editing
        {
            Target::Scratch
        } else {
            Target::resolved(selection, directory)
        }
    }

    pub fn retarget(&mut self, next: Target, text: &str) {
        self.allow_no_project = false;
        let changed =
            self.target.selection() != next.selection() || self.target.missing() != next.missing();
        if !self.target.same_destination(&next) {
            self.identity = Identity::default();
        }
        self.target = next;
        if changed {
            self.save(text);
        }
    }

    pub fn save(&mut self, text: &str) {
        self.initial = None;
        self.allow_no_project = false;
        if self.identity.pending_session().is_none() {
            self.next.reset_destination();
        }
        if self.identity.created()
            && let Some(saved) = self.saved()
            && (saved.goal != self.goal
                || saved.text.trim() != text.trim()
                || (!self.goal && saved.files != self.files))
        {
            self.identity.edited();
        }
        let draft = (self.slot.is_some()
            || !self.next.is_empty()
            || !text.is_empty()
            || !self.files.is_empty()
            || self.target.selection().is_some()
            || self.target.missing().is_some()
            || self.destination.is_some()
            || self.sandbox.is_some()
            || self.goal
            || self.mode.is_some()
            || self.identity.pending_session().is_some()
            || (!self.follows_model_defaults && self.preferred.is_some())
            || !self.parameters.is_empty())
        .then(|| LaunchDraft {
            text: text.to_owned(),
            next: self.next.clone(),
            quote_links: self.quote_links.clone(),
            files: self.files.clone(),
            expected_files: self.expected_files,
            project: self.target.selection().cloned(),
            destination: self.destination.clone(),
            missing: self.target.missing().cloned(),
            sandbox: self.sandbox.clone(),
            model: self.preferred.clone(),
            prepared_harness: self.prepared_harness.clone(),
            follows_model_defaults: self.follows_model_defaults,
            moved_model: self.moved_model,
            parameters: self.parameters.clone(),
            identity: self.identity.clone(),
            goal: self.goal,
            mode: self.mode.clone(),
            efforts: self.efforts.clone(),
        });
        if let Some(slot) = &self.slot {
            self.store
                .save_pending(&self.storage, &slot.scope, slot.id, draft);
        } else {
            self.store
                .save_launcher(&self.storage, self.target.pane(), draft);
        }
    }
}
