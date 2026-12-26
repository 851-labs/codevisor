use super::{Catalog, Connections, Scope};
use crate::{
    config::{Modes, Setting},
    session::Detail,
};
use desktop_core::Client;
use gpui::App;
use std::{collections::VecDeque, time::Instant};

const MAX_CHATS: usize = 16;

#[derive(Default)]
pub(super) struct Runtime(VecDeque<Saved>);

struct Saved {
    id: String,
    server: String,
    agent: String,
    created: Option<String>,
    project: String,
    cursor: u64,
    scope: Scope,
    account: Option<String>,
    modes: Option<Modes>,
    options: Vec<Setting>,
    goals: bool,
    steering: bool,
    checked: Instant,
}

impl Saved {
    fn applies(&self, detail: &Detail, scope: &Scope, account: Option<&str>) -> bool {
        let session = &detail.session;
        self.id == session.id
            && self.server == session.server_id
            && self.agent == session.agent_session_id
            && self.created == session.created_at
            && self.project == session.project_id
            && self.cursor <= detail.event_cursor
            && &self.scope == scope
            && self.account.as_deref() == account
            && self.checked.elapsed() < super::super::catalog::FRESHNESS
    }
}

impl Runtime {
    pub(super) fn apply(&mut self, detail: &Detail, catalog: &mut Catalog) -> bool {
        let session = &detail.session;
        if detail.runner || session.id.is_empty() || session.server_id.is_empty() {
            return false;
        }
        let at = self.0.iter().position(|saved| saved.id == session.id);
        if at.is_some_and(|i| self.0[i].cursor > detail.event_cursor) {
            return false;
        }
        let mut candidates = catalog
            .harnesses
            .iter_mut()
            .filter(|c| c.harness.id == session.harness_id);
        let Some(cap) = candidates.next().filter(|c| {
            candidates.next().is_none()
                && c.harness.available()
                && session
                    .harness_account_id
                    .as_deref()
                    .is_none_or(|id| Some(id) == c.harness.active_id())
                && session.is_archived != Some(true)
                && !session.agent_session_id.is_empty()
        }) else {
            if let Some(i) = at {
                self.0.remove(i);
            }
            return false;
        };
        let scope = Scope::new(detail);
        let account = cap.harness.active_id();
        if cap.inspection_failed {
            if !cap.config_options.is_empty()
                || cap.modes.is_some()
                || cap.supports_goals
                || cap.supports_steering
                || !cap.unapplied_config_selections.is_empty()
            {
                return false;
            }
            let Some(saved) = at
                .map(|i| &self.0[i])
                .filter(|saved| saved.applies(detail, &scope, account))
            else {
                return false;
            };
            cap.modes = saved
                .modes
                .as_ref()
                .filter(|modes| {
                    detail
                        .current_mode()
                        .is_none_or(|id| modes.available_modes.iter().any(|mode| mode.id == id))
                })
                .cloned();
            cap.supports_goals = saved.goals;
            cap.supports_steering = saved.steering;
            cap.config_options.clone_from(&saved.options);
            return cap.modes.is_some()
                || !saved.options.is_empty()
                || saved.goals
                || saved.steering;
        }
        if let Some(i) = at {
            self.0.remove(i);
        }
        if (cap.modes.is_some()
            || !cap.config_options.is_empty()
            || cap.supports_goals
            || cap.supports_steering)
            && cap.unapplied_config_selections.is_empty()
            && cap.controls_fit_cache()
        {
            self.0.push_front(Saved {
                id: session.id.clone(),
                server: session.server_id.clone(),
                agent: session.agent_session_id.clone(),
                created: session.created_at.clone(),
                project: session.project_id.clone(),
                cursor: detail.event_cursor,
                scope,
                account: account.map(str::to_owned),
                modes: cap.modes.clone(),
                options: cap.config_options.clone(),
                goals: cap.supports_goals,
                steering: cap.supports_steering,
                checked: Instant::now(),
            });
            self.0.truncate(MAX_CHATS);
        }
        false
    }
}

impl Catalog {
    pub(crate) fn recover_chat_controls(
        &mut self,
        client: &Client,
        detail: &Detail,
        cx: &mut App,
    ) -> bool {
        client.verified_server_id() == Some(detail.session.server_id.as_str())
            && self.current()
            && cx
                .default_global::<Connections>()
                .0
                .get_mut(&client.connection_id())
                .is_some_and(|entry| entry.runtime.apply(detail, self))
    }
}

#[cfg(test)]
mod tests;
