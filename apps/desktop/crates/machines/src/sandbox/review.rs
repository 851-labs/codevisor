use super::{Launch, Lifecycle, Sandbox, valid_id};
use crate::{
    Data, MachinesPane, Page, catalog::Profile, operation::Operation, sandbox_api::Source,
};
use anyhow::{Context, Result, ensure};
use gpui::Context as PaneContext;
use std::sync::Arc;

impl Sandbox {
    pub(crate) fn restore_profile<'a>(&self, profiles: &'a [Profile]) -> Option<&'a Profile> {
        let profile_id = self.profile_id.as_deref()?;
        let mut candidates = profiles.iter().filter(|p| p.id == profile_id);
        let profile = candidates.next()?;
        (candidates.next().is_none()
            && profile.source == self.source
            && profile.provider == self.provider
            && !profile.name.trim().is_empty()
            && self
                .account_id
                .as_ref()
                .is_none_or(|id| Some(id) == profile.account_id.as_ref()))
        .then_some(profile)
    }

    pub(crate) fn matches_review(&self, current: &Self) -> bool {
        self.id == current.id
            && self.source == current.source
            && self.created_at == current.created_at
            && self.created_on == current.created_on
            && self.name == current.name
            && self.provider == current.provider
            && self.provider_machine_id == current.provider_machine_id
            && self.account_id == current.account_id
            && self.profile_id == current.profile_id
            && self.profile_name == current.profile_name
            && self.device_id == current.device_id
            && self.replacing_device == current.replacing_device
            && self.machine_id == current.machine_id
            && self.runner == current.runner
            && self.project_id == current.project_id
            && self.project_name == current.project_name
            && self.repo_url == current.repo_url
            && self.remote_project_id == current.remote_project_id
            && self.workspace_id == current.workspace_id
            && self.workspace_name == current.workspace_name
            && self.agent_id == current.agent_id
            && self.agent.is_some() == current.agent.is_some()
            && self.state == current.state
            && self.power == current.power
            && self.archived_at == current.archived_at
            && self.restore_from == current.restore_from
            && self.kept_in_cloud == current.kept_in_cloud
            && self.cloud_recovery == current.cloud_recovery
            && self.has_saved_work == current.has_saved_work
            && self.has_saved_chats == current.has_saved_chats
    }

    pub(crate) fn restore_request(&self) -> Result<Launch> {
        let profile = self
            .profile_id
            .as_deref()
            .filter(|id| valid_id(id))
            .context("Missing restore profile.")?;
        ensure!(
            self.actions().contains(&Lifecycle::Restore)
                && valid_id(&self.id)
                && valid_id(&self.project_id)
                && self.workspace_id.as_deref().is_some_and(valid_id),
            "This archive isn’t ready to restore."
        );
        Ok(Launch {
            profile_id: profile.to_owned(),
            project_id: self.project_id.clone(),
            project_name: None,
            repo_url: None,
            restore_from: Some(self.id.clone()),
            name: None,
        })
    }

    pub(crate) fn accepts_restore(&self, created: &Self) -> bool {
        self.source == created.source
            && self.id != created.id
            && created.restores_workspace
            && created.restore_from.as_ref() == Some(&self.id)
            && created.profile_id == self.profile_id
            && created.provider == self.provider
            && created.project_id == self.project_id
            && created.repo_url == self.repo_url
            && created.cloud_recovery == self.cloud_recovery
            && created.runner == self.runner
            && self
                .workspace_id
                .as_ref()
                .zip(created.workspace_id.as_ref())
                .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
    }
}

impl Data {
    pub(crate) fn lifecycle_source(
        &self,
        target: &Sandbox,
        action: Lifecycle,
        profile: Option<&Profile>,
        signed_in: bool,
    ) -> Option<Source> {
        let current = self.sandbox(&target.id)?;
        if !target.matches_review(current)
            || !current.actions().contains(&action)
            || (current.source == Source::Cloud && !signed_in)
        {
            return None;
        }
        if action == Lifecycle::Restore
            && (self.restore_profile(current)? != profile?
                || !current.unique_archive(&self.sandboxes))
        {
            return None;
        }
        Some(current.source)
    }

    fn restore_profile(&self, target: &Sandbox) -> Option<&Profile> {
        if target.source == Source::Cloud && !self.consent.as_ref().is_some_and(|c| c.agreed) {
            return None;
        }
        target.restore_profile(&self.catalog.profiles)
    }
}

impl MachinesPane {
    pub(crate) fn sandbox_action(
        &self,
        target: Arc<Sandbox>,
        action: Lifecycle,
    ) -> Option<impl Fn(&mut Self, &mut PaneContext<Self>) + use<>> {
        let profile = if action == Lifecycle::Restore {
            Some(Arc::new(self.data.restore_profile(&target)?.clone()))
        } else {
            None
        };
        let server = self.api.server.connection_id();
        let session = self.api.cloud.as_ref().map(|c| Arc::downgrade(&c.scope));
        Some(move |pane: &mut Self, cx: &mut PaneContext<Self>| {
            let same_login = match (&session, &pane.api.cloud) {
                (Some(saved), Some(current)) => saved.ptr_eq(&Arc::downgrade(&current.scope)),
                (None, None) => true,
                _ => false,
            };
            let operation = Operation::Lifecycle {
                target: target.clone(),
                profile: profile.clone(),
                action,
            };
            if !matches!(&pane.page, Page::Sandbox { id, .. } if id == &target.id)
                || pane.api.server.connection_id() != server
                || !same_login
                || Source::for_operation(&operation, &pane.data, pane.api.cloud.is_some()).is_none()
            {
                pane.error = Some("The sandbox changed. Review the current details.".into());
                cx.notify();
                return;
            }
            pane.request(operation, cx)
        })
    }
}
