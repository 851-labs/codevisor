use super::{
    Desk,
    transition::{Change, available},
};
use desktop_core::navigation::Session;
use desktop_notifications::{BotMessagePreview, ChatAttentionEvent, ChatAttentionKind};
use gpui::{Context, EventEmitter};
use uuid::Uuid;

pub(crate) struct Announcement {
    id: String,
    kind: ChatAttentionKind,
}

impl EventEmitter<Announcement> for Desk {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Presence {
    Closed,
    Open,
    Focused,
}

impl Announcement {
    fn event(
        &self,
        server: &str,
        chat: &Session,
        presence: Presence,
    ) -> Option<ChatAttentionEvent> {
        if presence == Presence::Focused
            || (presence == Presence::Closed
                && !chat.is_detached
                && chat.created_by_agent_id.is_some())
        {
            return None;
        }
        let bot_message = chat
            .latest_bot_message
            .as_ref()
            .filter(|_| self.kind == ChatAttentionKind::Finished)
            .map(|item| BotMessagePreview {
                text: item.text.clone(),
                attachment_names: item.attachment_names.clone(),
            });
        Some(ChatAttentionEvent {
            session_id: chat.id.clone(),
            server_id: server.to_owned(),
            session_title: chat.title.clone(),
            kind: self.kind,
            bot_message,
        })
    }
}

impl Desk {
    pub(in crate::desk) fn publish_attention(&self, changes: Vec<Change>, cx: &mut Context<Self>) {
        for change in changes {
            match change {
                Change::Clear(id) => self
                    .notifications
                    .clear_notifications(&self.machine.id, &id),
                Change::Announce(id, kind) => cx.emit(Announcement { id, kind }),
            }
        }
    }

    pub(in crate::desk) fn known_notification(&self, id: &str) -> Option<&Session> {
        if self.loading || Uuid::try_parse(id).is_err() {
            return None;
        }
        available(&self.machine.id, &self.nav, id)
    }

    pub(crate) fn notification_session(&self, id: &str) -> Option<&Session> {
        if self.offline.is_some() {
            return None;
        }
        self.known_notification(id)
    }

    pub(crate) fn notification_event(
        &self,
        notice: &Announcement,
        visible: Option<&Self>,
        main_active: bool,
    ) -> Option<ChatAttentionEvent> {
        let chat = self.notification_session(&notice.id)?;
        let presence = match visible {
            Some(desk) if desk.current_chat_is(self.client.connection_id(), &chat.id) => {
                if main_active && !desk.modal_open() {
                    Presence::Focused
                } else {
                    Presence::Open
                }
            }
            _ => Presence::Closed,
        };
        notice.event(&self.machine.id, chat, presence)
    }
}

#[cfg(test)]
mod tests;
