use super::{ActiveDraft, Catalog, ComposerConfig, ModelSelection};

impl ModelSelection {
    pub(super) fn prepare(catalog: &Catalog, draft: &ActiveDraft, runner: bool) -> Self {
        if runner || draft.identity.configuration_bound() || draft.preferred.is_some() {
            return Self::Empty;
        }
        let Some(harness) = draft
            .prepared_harness
            .as_deref()
            .or_else(|| ComposerConfig::first_harness(catalog))
        else {
            return Self::Empty;
        };
        let Some(mut config) = ComposerConfig::before_model(catalog, harness, &draft.parameters)
        else {
            return Self::Empty;
        };
        if let Some(mode) = &draft.mode {
            config.set_mode(mode);
        }
        Self::Prepared {
            harness: harness.to_owned(),
            config,
        }
    }

    pub(in crate::launch) fn ready(&self) -> bool {
        matches!(self, Self::Ready { .. })
    }

    pub(in crate::launch) fn default_for_send(
        &self,
        catalog: &Catalog,
        draft: &ActiveDraft,
        runner: bool,
    ) -> Option<Self> {
        let Self::Prepared { harness, .. } = self else {
            return None;
        };
        if runner
            || draft.goal
            || draft.sandbox.is_some()
            || draft.preferred.is_some()
            || draft
                .prepared_harness
                .as_ref()
                .is_some_and(|id| id != harness)
            || !catalog.current()
            || !draft.parameters.keys().all(|id| {
                self.options()
                    .iter()
                    .any(|option| option.id == *id && option.mode())
            })
        {
            return None;
        }
        let model = catalog.current_model(harness)?;
        let mut parameters = draft.parameters.clone();
        let mut config = ComposerConfig::resolve(catalog, &model, &mut parameters)?;
        if parameters != draft.parameters
            || draft
                .mode
                .as_deref()
                .is_some_and(|mode| !config.set_mode(mode))
        {
            return None;
        }
        Some(Self::Ready {
            model,
            config,
            scoped: None,
        })
    }

    pub(in crate::launch) fn remember_prepared(&self, draft: &mut ActiveDraft) {
        if let Self::Prepared { harness, .. } = self {
            draft.prepared_harness = (draft.identity.pending_session().is_some()
                || draft.goal
                || draft.mode.is_some()
                || !draft.parameters.is_empty())
            .then(|| harness.clone());
        }
    }

    pub(in crate::launch) fn harness(&self) -> Option<&str> {
        match self {
            Self::Prepared { harness, .. } => Some(harness),
            _ => self.model().map(|model| model.harness.as_str()),
        }
    }
}
