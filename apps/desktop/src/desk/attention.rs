use super::Desk;
use desktop_core::{ConnectionId, navigation::AttentionMark};

#[derive(Debug, PartialEq)]
pub(super) struct ManualUnread {
    connection: ConnectionId,
    session: String,
    sequence: u64,
}

impl ManualUnread {
    pub(super) fn matches(
        &self,
        connection: ConnectionId,
        session: &str,
        sequence: Option<u64>,
    ) -> bool {
        self.connection == connection && self.session == session && Some(self.sequence) == sequence
    }

    fn change(held: &mut Option<Self>, connection: ConnectionId, id: &str, change: AttentionMark) {
        match change {
            AttentionMark::Hold(sequence) => {
                *held = Some(Self {
                    connection,
                    session: id.to_owned(),
                    sequence,
                })
            }
            AttentionMark::Release(sequence)
                if held
                    .as_ref()
                    .is_some_and(|old| old.matches(connection, id, Some(sequence))) =>
            {
                *held = None
            }
            AttentionMark::Release(_) => {}
        }
    }
}

impl Desk {
    fn current_chat_is(&self, connection: ConnectionId, session: &str) -> bool {
        self.visible
            && self.current().is_some_and(|pane| {
                pane.session_id() == Some(session)
                    && self
                        .session_client(pane.resource_server_id.as_deref())
                        .is_some_and(|client| client.connection_id() == connection)
            })
    }

    pub(super) fn update_manual_unread(
        &mut self,
        connection: ConnectionId,
        id: &str,
        change: AttentionMark,
    ) {
        if self.current_chat_is(connection, id) {
            ManualUnread::change(&mut self.manual_unread, connection, id, change);
        }
    }

    pub(super) fn release_unfocused_mark(&mut self) {
        if self
            .manual_unread
            .as_ref()
            .is_some_and(|held| !self.current_chat_is(held.connection, &held.session))
        {
            self.manual_unread = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;

    fn connection() -> ConnectionId {
        Client::new("http://127.0.0.1:6000", None)
            .unwrap()
            .connection_id()
    }

    #[test]
    fn an_explicit_mark_survives_the_echo_but_never_another_chat_or_reply() {
        let owner = connection();
        let mut hold = None;
        ManualUnread::change(&mut hold, owner, "chat", AttentionMark::Hold(7));
        let mark = hold.as_ref().unwrap();
        assert!(mark.matches(owner, "chat", Some(7)));
        assert!(!mark.matches(connection(), "chat", Some(7)));
        assert!(!mark.matches(owner, "other", Some(7)));
        assert!(!mark.matches(owner, "chat", Some(8)));
        assert!(!mark.matches(owner, "chat", None));
        ManualUnread::change(&mut hold, owner, "chat", AttentionMark::Release(7));
        assert!(hold.is_none());
    }

    #[test]
    fn a_late_failure_cannot_release_a_newer_unread_mark() {
        let owner = connection();
        let mut hold = None;
        ManualUnread::change(&mut hold, owner, "chat", AttentionMark::Hold(6));
        ManualUnread::change(&mut hold, owner, "chat", AttentionMark::Hold(7));
        ManualUnread::change(&mut hold, owner, "chat", AttentionMark::Release(6));
        assert!(hold.as_ref().unwrap().matches(owner, "chat", Some(7)));
        ManualUnread::change(&mut hold, owner, "chat", AttentionMark::Release(7));
        assert!(hold.is_none());
    }
}
