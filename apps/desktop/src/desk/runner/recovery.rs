use super::{Client, Content, Desk, Navigation, Session, chat};
use crate::desk::Destination;
use crate::drafts::SuspendedChat;
use anyhow::{Result, ensure};
use gpui::{Context, Window};

#[derive(Clone)]
pub(crate) struct RunnerChat {
    pub workspace: String,
    pub project: String,
    session: String,
    created: String,
    pub title: String,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum RunnerChatState {
    Pending,
    Missing,
    Selected,
    Rejected,
}

impl RunnerChat {
    fn capture(nav: &Navigation, device: &str, workspace: &str, pane: &str) -> Option<Self> {
        let current = chat(nav, device, workspace, pane)?;
        Some(Self {
            workspace: workspace.into(),
            project: nav.projects.first()?.id.clone(),
            session: current.id.clone(),
            created: current.created_at.clone(),
            title: current.title.clone(),
        })
    }

    fn matches(&self, next: &Session) -> bool {
        self.session == next.id
            && self.created == next.created_at
            && self.project.eq_ignore_ascii_case(&next.project_id)
            && next.workspace_id.as_ref() == Some(&self.workspace)
    }

    fn listed(&self, nav: &Navigation, device: &str) -> RunnerChatState {
        if let Some(session) = chat(nav, device, &self.workspace, &self.session)
            && self.matches(session)
        {
            return RunnerChatState::Selected;
        }
        if nav
            .sessions
            .iter()
            .any(|row| row.id.eq_ignore_ascii_case(&self.session))
            || nav
                .panes
                .iter()
                .any(|pane| pane.id.eq_ignore_ascii_case(&self.session))
            || (!nav.workspaces.is_empty()
                && super::workspace(nav, device, &self.workspace).is_none())
        {
            return RunnerChatState::Rejected;
        }
        RunnerChatState::Missing
    }

    pub async fn reopen(&self, client: &Client) -> Result<()> {
        let next = desktop_chat::reopen_runner_chat(client, &self.project, &self.session).await?;
        ensure!(
            self.matches(&next),
            "The restored chat doesn’t match this workspace."
        );
        Ok(())
    }
}

impl Desk {
    pub(crate) fn interrupted_runner_chat(&self) -> Option<(RunnerChat, SuspendedChat)> {
        let device = self.client.runner_device()?;
        let pane = self.current()?;
        if !self.visible
            || self.launches.selected.is_some()
            || self.machine.id != device
            || !matches!(self.views.get(&pane.id), Some(Content::Chat(..)))
            || self.archives.active(&pane.workspace_id)
        {
            return None;
        }
        let chat = RunnerChat::capture(&self.nav, device, &pane.workspace_id, &pane.id)?;
        let address = self.suspended_chat(&chat.session)?;
        Some((chat, address))
    }

    pub(crate) fn deliver_runner_message(
        &self,
        chat: &RunnerChat,
        address: &SuspendedChat,
        message: desktop_chat::WakeMessage,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(device) = self.client.runner_device() else {
            return false;
        };
        if !self.visible
            || self.loading
            || self.offline.is_some()
            || self.suspended_chat(&chat.session).as_ref() != Some(address)
            || self
                .current()
                .is_none_or(|p| p.id != chat.session || p.workspace_id != chat.workspace)
            || chat.listed(&self.nav, device) != RunnerChatState::Selected
            || !address.contains(&self.profile.read(cx).drafts, &message)
        {
            return false;
        }
        let Some(session) = self.nav.session(&chat.session) else {
            return false;
        };
        let Some(Content::Chat(_, view)) = self.views.get(&chat.session) else {
            return false;
        };
        view.update(cx, |pane, cx| {
            pane.connection_id() == self.client.connection_id()
                && pane.session_id() == chat.session
                && pane.send_after_wake(vec![message], session, w, cx)
        })
    }

    pub(crate) fn stage_runner_chat(
        &mut self,
        expected: &RunnerChat,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> RunnerChatState {
        if self.loading || self.offline.is_some() {
            return RunnerChatState::Pending;
        }
        if self.visible
            || self.runner_project() != Some(expected.project.as_str())
            || self.archives.active(&expected.workspace)
        {
            return RunnerChatState::Rejected;
        }
        let state = expected.listed(&self.nav, &self.machine.id);
        if state == RunnerChatState::Selected {
            self.navigate(
                Some(Destination {
                    workspace: expected.workspace.clone(),
                    pane: expected.session.clone(),
                }),
                w,
                cx,
            );
        }
        state
    }
}

#[cfg(test)]
mod tests;
