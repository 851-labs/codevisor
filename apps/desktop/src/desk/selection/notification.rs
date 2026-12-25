use super::Desk;
use crate::desk::workspace::FocusRequest;
use desktop_core::{ConnectionId, navigation::Session};
use gpui::Window;
use std::time::{Duration, Instant};

const RETURN_WINDOW: Duration = Duration::from_secs(45);

pub(crate) struct Chat {
    connection: ConnectionId,
    id: String,
    project: String,
    workspace: Option<String>,
    created_at: String,
}

impl Chat {
    fn new(connection: ConnectionId, chat: &Session) -> Self {
        Self {
            connection,
            id: chat.id.clone(),
            project: chat.project_id.clone(),
            workspace: chat.workspace_id.clone(),
            created_at: chat.created_at.clone(),
        }
    }

    fn matches(&self, connection: ConnectionId, chat: &Session) -> bool {
        self.connection == connection
            && self.id == chat.id
            && self.project == chat.project_id
            && self.workspace == chat.workspace_id
            && self.created_at == chat.created_at
    }

    pub(crate) fn resolve(self, owner: &Desk) -> Option<String> {
        let chat = owner.notification_session(&self.id)?;
        self.matches(owner.client.connection_id(), chat)
            .then_some(self.id)
    }
}

pub(super) struct Pending {
    chat: Chat,
    focus: FocusRequest,
    expires: Instant,
}

impl Pending {
    fn new(chat: Chat, focus: FocusRequest, now: Instant) -> Self {
        Self {
            chat,
            focus,
            expires: now + RETURN_WINDOW,
        }
    }

    fn take(held: &mut Option<Self>, source: ConnectionId, now: Instant) -> Option<Self> {
        held.take_if(|pending| pending.chat.connection == source || now >= pending.expires)
            .filter(|pending| now < pending.expires)
    }
}

impl Desk {
    pub(crate) fn offline_notification(&self, id: &str) -> Option<Chat> {
        self.offline.as_ref()?;
        let chat = self.known_notification(id)?;
        Some(Chat::new(self.client.connection_id(), chat))
    }

    pub(crate) fn defer_notification(&mut self, chat: Chat, window: &Window) -> bool {
        if !self.visible
            || self.modal_open()
            || self.context_menu.is_some()
            || window.has_active_prompt()
        {
            return false;
        }
        self.cancel_selection();
        let focus = self.claim_open_focus();
        self.selection.notification = Some(Pending::new(chat, focus, Instant::now()));
        true
    }

    pub(crate) fn take_notification(
        &mut self,
        source: ConnectionId,
        window: &Window,
    ) -> Option<Chat> {
        let pending = Pending::take(&mut self.selection.notification, source, Instant::now())?;
        self.still_selected(&pending.focus, window)
            .then_some(pending.chat)
    }
}

#[cfg(test)]
mod tests;
