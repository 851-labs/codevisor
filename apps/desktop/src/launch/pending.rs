use super::{
    ActiveDraft, Existing, LaunchDraft, LaunchEvent, Launcher, Route,
    start::{self, Start},
};
use gpui::Context;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[cfg(test)]
mod tests;

pub(crate) enum Origin {
    Normal(Option<Existing>),
    Pending(Slot, Box<LaunchDraft>),
}

impl From<Option<Existing>> for Origin {
    fn from(pane: Option<Existing>) -> Self {
        Self::Normal(pane)
    }
}

impl Origin {
    pub(crate) fn resume(scope: String, id: Uuid, draft: LaunchDraft) -> Self {
        Self::Pending(Slot { scope, id }, Box::new(draft))
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Slot {
    pub(super) scope: String,
    pub(super) id: Uuid,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Execution {
    pub(super) scope: String,
    project: Option<String>,
}

impl Execution {
    pub(super) fn new(route: &Route, request: &Start) -> Self {
        let project = request
            .guest
            .as_ref()
            .map(|guest| guest.ready.remote_project_id.clone())
            .or_else(|| request.target.selection().map(|p| p.id.clone()));
        Self {
            scope: route.scope.clone(),
            project,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(crate) struct PendingSnapshot {
    pub title: String,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub scope: Option<String>,
    pub workspace: String,
    pub session: Option<String>,
    pub status: &'static str,
    pub busy: bool,
}

impl LaunchDraft {
    pub(crate) fn pending_snapshot(&self) -> PendingSnapshot {
        let execution = self.identity.execution.as_ref();
        let scope = execution
            .map(|e| e.scope.clone())
            .or_else(|| self.destination.as_ref()?.scope.clone());
        let project = match execution {
            Some(execution) => execution.project.clone(),
            None => self.project.as_ref().map(|p| p.id.clone()),
        };
        let project_name = self
            .project
            .as_ref()
            .map(|p| p.name.clone())
            .or_else(|| self.missing.as_ref().map(|p| p.name.clone()));
        let title = if self.text.trim().is_empty() {
            self.files
                .first()
                .map(|f| f.label().to_owned())
                .unwrap_or_else(|| "New chat".into())
        } else {
            start::title(&self.text)
        };
        PendingSnapshot {
            title,
            project,
            project_name,
            scope,
            workspace: self.identity.pending_workspace().to_owned(),
            session: self.identity.pending_session().map(str::to_owned),
            status: if self.missing.is_some() {
                "Set up project"
            } else if self.identity.resumes_worktree(self.project.as_ref()) {
                "Resume setup"
            } else {
                "Resume draft"
            },
            busy: false,
        }
    }
}

impl ActiveDraft {
    pub(super) fn saved(&self) -> Option<LaunchDraft> {
        match &self.slot {
            Some(slot) => self
                .store
                .pending_launch(&self.storage, &slot.scope, slot.id),
            None => self.store.launcher(&self.storage, self.target.pane()),
        }
    }

    pub(super) fn detach(&mut self, scope: &str) -> Option<Uuid> {
        self.identity.pending_session()?;
        let id = Uuid::new_v4();
        let saved = self.saved()?;
        if self.slot.is_some()
            || self.target.pane().is_some()
            || !self.store.begin_pending(&self.storage, scope, id, &saved)
        {
            return None;
        }
        self.slot = Some(Slot {
            scope: scope.to_owned(),
            id,
        });
        Some(id)
    }

    pub(super) fn finish(&self) {
        if let Some(slot) = &self.slot {
            self.store
                .save_pending(&self.storage, &slot.scope, slot.id, None);
        }
    }
}

impl Launcher {
    pub(crate) fn can_recover(&self, cx: &gpui::App) -> bool {
        !self.readonly()
            && self.draft.slot.is_none()
            && self.draft.target.pane().is_none()
            && !self.attachments.staging()
            && !self.client.is_runner()
            && !self.draft.identity.created()
            && self.draft.files.is_empty()
            && self.editor.read(cx).value().is_empty()
            && self.draft.store.has_legacy_home(&self.draft.owner)
    }

    pub(super) fn begin_send(&mut self, cx: &mut Context<Self>) -> bool {
        self.draft.identity.begin();
        self.selection.remember_prepared(&mut self.draft);
        self.save_draft(cx);
        if self.draft.target.pane().is_some() {
            return true;
        }
        if self.draft.slot.is_some() {
            return self.draft.saved().is_some();
        }
        let Some(id) = self.draft.detach(&self.scope) else {
            self.send_error =
                Some("Couldn’t save this draft. Reopen New Chat and try again.".into());
            cx.notify();
            return false;
        };
        cx.emit(LaunchEvent::Started(id));
        true
    }

    pub(crate) fn pending_snapshot(&self, cx: &gpui::App) -> Option<PendingSnapshot> {
        let slot = self.draft.slot.as_ref()?;
        let mut info =
            self.draft
                .store
                .pending_snapshot(&self.draft.storage, &slot.scope, slot.id)?;
        info.busy = self.sending()
            || self.fleet.switching()
            || self.sandbox.busy()
            || self.attachments.staging()
            || self.fleet.waiting_for_connection();
        info.status = if self.send_error.is_some() {
            "Send failed"
        } else if self.preparing_opening() {
            "Preparing attachments…"
        } else if self.review_checkout(cx) {
            "Review project setup"
        } else if self.sending() && self.draft.target.missing().is_some() {
            "Setting up project…"
        } else if self.waiting.is_some() {
            "Waiting for update…"
        } else if self.git_prompt().is_some() {
            "Waiting for Git sign-in"
        } else if self.sandbox.busy() {
            "Setting up sandbox…"
        } else if self
            .worktree
            .as_ref()
            .is_some_and(|view| view.read(cx).running())
        {
            "Setting up worktree…"
        } else if self.sending() {
            if self.draft.identity.created() {
                "Sending…"
            } else {
                "Starting chat…"
            }
        } else if !self.routed() {
            "Reconnect machine"
        } else if info.busy {
            "Preparing…"
        } else {
            info.status
        };
        Some(info)
    }
}
