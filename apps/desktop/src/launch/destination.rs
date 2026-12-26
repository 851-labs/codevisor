use super::{LaunchEvent, Launcher, Target, draft::Destination, sandbox::Choice};
use desktop_projects::ProjectPreferences;
use gpui::Context;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RememberedDestination {
    account: String,
    composer: Destination,
    sandbox: Option<Choice>,
}

impl RememberedDestination {
    fn matches(&self, account: &str, composer: &Destination) -> bool {
        !account.is_empty()
            && self.account == account
            && !self.composer.runner
            && !composer.runner
            && !self.composer.server.is_empty()
            && self.composer.server == composer.server
            && !self.composer.instance.is_empty()
            && self.composer.instance == composer.instance
            && self
                .composer
                .scope
                .as_deref()
                .is_some_and(|scope| !scope.is_empty())
            && self.composer.scope == composer.scope
    }
}

impl Launcher {
    pub(super) fn resolve_machine_default(&mut self, cx: &Context<Self>) {
        if !self.draft.moved_model {
            return;
        }
        let profile = self.profile.upgrade();
        let preferred = self.fleet.route(&self.draft.machine).and_then(|route| {
            if self.runner_destination()
                || self.connection() != Some(route.client.connection_id())
                || !matches!(self.selection, super::ModelSelection::Empty)
            {
                return None;
            }
            profile
                .as_ref()?
                .read(cx)
                .preferences
                .servers
                .get(&route.scope)?
                .preferred_model
                .as_ref()
        });
        self.draft.resolve_machine_default(&self.catalog, preferred);
        self.save_draft(cx);
    }

    pub(super) fn remember_destination(&mut self, cx: &mut Context<Self>) {
        self.draft.initial = None;
        if self.draft.slot.is_some() || self.draft.target.pane().is_some() {
            return;
        }
        let saved = self.preferred_destination();
        cx.emit(LaunchEvent::Destination(saved.map(Box::new)));
    }

    fn preferred_destination(&self) -> Option<RememberedDestination> {
        if !self.fleet.can_connect()
            || !self.routed()
            || self.client.is_runner()
            || self
                .draft
                .sandbox
                .as_ref()
                .is_some_and(|plan| plan.requires_review)
            || self.draft.machine == self.draft.owner && self.draft.sandbox.is_none()
        {
            return None;
        }
        let composer = self.fleet.route(&self.draft.machine)?.identity()?;
        Some(RememberedDestination {
            account: self.fleet.account.clone()?,
            composer,
            sandbox: self.draft.sandbox.as_ref().map(|plan| plan.choice.clone()),
        })
    }

    pub(super) fn restore_destination(&mut self, cx: &Context<Self>) {
        let Some(saved) = self.draft.initial.as_ref() else {
            return;
        };
        if self.readonly()
            || self.menu.is_some()
            || self.fleet.waiting_for_connection()
            || self.editor.read(cx).text().len() != 0
            || !self.draft.files.is_empty()
            || self.draft.slot.is_some()
            || self.draft.identity.configuration_bound()
            || self.draft.target.pane().is_some()
            || self.attachments.staging()
        {
            self.draft.initial = None;
            return;
        }
        let Some(account) = self
            .fleet
            .account
            .as_deref()
            .filter(|_| self.fleet.can_connect())
        else {
            return;
        };
        if account != saved.account {
            self.draft.initial = None;
            return;
        }
        let Some(route) = self.fleet.route(&saved.composer.server) else {
            return;
        };
        let Some(composer) = route
            .identity()
            .filter(|current| saved.matches(account, current))
        else {
            self.draft.initial = None;
            return;
        };
        let sandbox = saved.sandbox.clone();
        if composer.server != self.draft.owner {
            let project = cx
                .try_global::<ProjectPreferences>()
                .and_then(|preferences| preferences.last_selection(&composer.server))
                .cloned();
            self.draft.target = Target::selected(project);
            self.draft.machine = composer.server.clone();
            self.draft.destination = Some(composer);
            self.draft.preferred = None;
            self.draft.parameters.clear();
            self.draft.machine_changed();
        }
        self.draft.sandbox =
            sandbox.map(|choice| choice.plan(&self.fleet.channel, Some(account.to_owned())));
        self.draft.initial = None;
    }
}

#[cfg(test)]
mod tests;
