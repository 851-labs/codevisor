use crate::{TranscriptPane, api::Item};
use desktop_core::ConnectionId;

impl TranscriptPane {
    pub fn chat_prompt_sequence(
        &self,
        connection: ConnectionId,
        session: &str,
        message: &str,
    ) -> Option<u64> {
        if !(self.ready
            && self.host.is_some()
            && self.conversation.is_none()
            && self.subagent.is_none()
            && !self.bot_thread.is_reader()
            && !self.client.is_runner()
            && self.client.connection_id() == connection
            && self.session_id == session)
        {
            return None;
        }
        self.history
            .turns
            .iter()
            .rev()
            .take(32)
            .find(|turn| turn.item.confirms(session, message))
            .map(|turn| turn.item.sequence)
    }
}

impl Item {
    fn confirms(&self, session: &str, message: &str) -> bool {
        self.role == "user"
            && !self.is_generating
            && !message.is_empty()
            && !session.is_empty()
            && self.session_id.eq_ignore_ascii_case(session)
            && self
                .message_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(message))
            && self.sent_by_agent_id.is_none()
            && self.sent_by_agent_machine_id.is_none()
            && self.attribution.is_none()
            && matches!(self.origin.as_deref(), None | Some("user"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_local_user_prompt_confirms_the_matching_message() {
        let mut item = Item {
            role: "user".into(),
            session_id: "chat".into(),
            message_id: Some("Id".into()),
            ..Item::default()
        };
        assert!(item.confirms("CHAT", "id"));
        assert!(!item.confirms("peer", "id"));
        assert!(!item.confirms("chat", "other"));
        for origin in ["event", "fork", "system", "unsupported"] {
            item.origin = Some(origin.into());
            assert!(!item.confirms("chat", "id"));
        }
        item.origin = Some("user".into());
        assert!(item.confirms("chat", "id"));
        item.sent_by_agent_id = Some("peer".into());
        assert!(!item.confirms("chat", "id"));
        item.sent_by_agent_id = None;
        item.role = "assistant".into();
        assert!(!item.confirms("chat", "id"));
    }
}
