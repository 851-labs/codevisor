use super::{Content, Desk, Pane};
use crate::drafts::{SuspendedChat, local_session};
use desktop_chat::WakeMessage;
use desktop_core::navigation::{Navigation, Session};
use gpui::{App, Context, Window};

const CHECK: &str =
    "Couldn’t verify the original chat. Review your pending message before retrying.";

pub(crate) struct InterruptedChat {
    pub title: String,
    pub address: SuspendedChat,
    binding: Binding,
}

impl InterruptedChat {
    pub fn workspace(&self) -> &str {
        &self.binding.workspace
    }
    pub fn project(&self) -> &str {
        &self.binding.project
    }
}

pub(crate) struct ReconnectMessage {
    pub chat: InterruptedChat,
    pub messages: Vec<WakeMessage>,
}

#[derive(Eq, PartialEq)]
struct Binding {
    workspace: String,
    project: String,
    session: String,
    harness: String,
    pane: String,
    pane_created: String,
    created: String,
}

fn unique<'a>(ids: impl Iterator<Item = &'a String>, id: &str) -> bool {
    ids.filter(|candidate| candidate.eq_ignore_ascii_case(id))
        .count()
        == 1
}

impl Binding {
    fn capture(nav: &Navigation, server: &str, pane: &Pane) -> Option<Self> {
        let workspace = nav.workspace(&pane.workspace_id)?;
        let session = local_session(nav, server, pane, workspace)?;
        let project = nav.project(&session.project_id)?;
        if project.is_bot
            || session.created_at.is_empty()
            || pane.created_at.is_empty()
            || session.harness_id.is_empty()
            || session.id != pane.session_id()?
            || !unique(nav.sessions.iter().map(|s| &s.id), &session.id)
            || !unique(nav.workspaces.iter().map(|s| &s.id), &workspace.id)
            || !unique(nav.panes.iter().map(|s| &s.id), &pane.id)
            || !unique(nav.projects.iter().map(|s| &s.id), &project.id)
        {
            return None;
        }
        Some(Self {
            workspace: workspace.id.clone(),
            project: project.id.clone(),
            session: session.id.clone(),
            harness: session.harness_id.clone(),
            pane: pane.id.clone(),
            pane_created: pane.created_at.clone(),
            created: session.created_at.clone(),
        })
    }
}

impl Desk {
    pub(super) fn suspended_chat(&self, session: &str) -> Option<SuspendedChat> {
        SuspendedChat::new(
            &self.owner,
            self.client.machine_scope(&self.machine)?,
            session,
        )
    }

    pub(crate) fn interrupted_chat(&self, cx: &App) -> Option<InterruptedChat> {
        if !self.visible
            || self.loading
            || self.bots.is_some()
            || self.archived()
            || self.launches.selected.is_some()
            || !self.client.is_relayed()
            || self.client.is_runner()
        {
            return None;
        }
        let pane = self.current()?;
        let binding = Binding::capture(&self.nav, &self.machine.id, pane)?;
        let Content::Chat(_, view) = self.views.get(&binding.pane)? else {
            return None;
        };
        let chat = view.read(cx);
        if chat.session_id() != binding.session
            || chat.connection_id() != self.client.connection_id()
        {
            return None;
        }
        Some(InterruptedChat {
            title: self.nav.session(&binding.session)?.title.clone(),
            address: self.suspended_chat(&binding.session)?,
            binding,
        })
    }

    pub(crate) fn expect_return(&mut self, pending: ReconnectMessage) {
        self.returning_message = Some(pending);
    }

    fn returned_session(&self, original: &InterruptedChat) -> Option<&Session> {
        if self.loading
            || self.offline.is_some()
            || !self.visible
            || self.archived()
            || self.bots.is_some()
            || self.client.is_runner()
            || !self.client.is_relayed()
            || self.suspended_chat(&original.binding.session)? != original.address
            || Binding::capture(&self.nav, &self.machine.id, self.current()?)? != original.binding
        {
            return None;
        }
        self.nav.session(&original.binding.session)
    }

    pub(super) fn reconnect_message(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.returning_message.is_none() || self.loading || self.restoring_selection() {
            return;
        }
        let Some(pending) = self.returning_message.take() else {
            return;
        };
        if self.returned_session(&pending.chat).is_none() {
            self.notice = Some(CHECK.into());
            return;
        }
        let drafts = self.profile.read(cx).drafts.clone();
        let receipt = drafts.checkpoint();
        desktop_ui::run_in(w, cx, receipt, move |desk, saved, w, cx| {
            let Some(session) = desk.returned_session(&pending.chat) else {
                return;
            };
            let Some(Content::Chat(_, view)) = desk.views.get(&pending.chat.binding.pane) else {
                return;
            };
            if saved.is_err()
                || !pending
                    .messages
                    .iter()
                    .all(|message| pending.chat.address.contains(&drafts, message))
                || !view.update(cx, |pane, cx| {
                    pane.connection_id() == desk.client.connection_id()
                        && pane.session_id() == session.id
                        && pane.send_after_wake(pending.messages, session, w, cx)
                })
            {
                desk.notice = Some(CHECK.into());
            }
        })
        .detach();
    }
}

#[cfg(test)]
mod tests;
