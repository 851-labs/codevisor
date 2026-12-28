use super::{Inspector, WorkspaceData};
use desktop_core::{
    Client, ConnectionId,
    navigation::{Machine, Navigation},
};

#[derive(Default)]
pub(super) struct SessionHarness {
    navigation_id: Option<String>,
}

impl Inspector {
    pub fn set_session_harness(
        &mut self,
        source: Option<(&Machine, &Client, &Navigation)>,
    ) -> bool {
        self.session_harness.update(
            self.clients.chat.connection_id(),
            self.session_id.as_deref(),
            source,
        )
    }

    pub(super) fn harness_icon_id(&self) -> Option<&str> {
        self.session_harness
            .icon_id(self.session_id.as_deref(), &self.data)
    }
}

impl SessionHarness {
    fn update(
        &mut self,
        connection: ConnectionId,
        session: Option<&str>,
        source: Option<(&Machine, &Client, &Navigation)>,
    ) -> bool {
        let next = source.and_then(|(machine, client, nav)| {
            if client.connection_id() != connection
                || client.verified_server_id() != Some(machine.id.as_str())
            {
                return None;
            }
            current_harness(nav, &machine.id, session?)
        });
        if self.navigation_id.as_deref() == next {
            return false;
        }
        self.navigation_id = next.map(str::to_owned);
        true
    }

    fn icon_id<'a>(&'a self, session: Option<&str>, data: &'a WorkspaceData) -> Option<&'a str> {
        self.navigation_id
            .as_deref()
            .or_else(|| data.session(session).map(|chat| chat.harness_id.as_str()))
    }
}

fn current_harness<'a>(nav: &'a Navigation, server: &str, id: &str) -> Option<&'a str> {
    if !valid_id(id) {
        return None;
    }
    let mut matches = nav
        .sessions
        .iter()
        .filter(|s| s.id.eq_ignore_ascii_case(id));
    let chat = matches.next()?;
    if matches.next().is_some()
        || chat.is_archived
        || chat
            .server_id
            .as_deref()
            .is_some_and(|owner| owner != server)
        || !valid_id(&chat.harness_id)
    {
        return None;
    }
    Some(&chat.harness_id)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.trim() == id && !id.contains(char::is_control)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[derive(Clone)]
    struct Owner {
        machine: Machine,
        client: Client,
        nav: Navigation,
    }

    impl Owner {
        fn new() -> Self {
            let machine = from_value(json!({
                "id":"peer", "machineId":"installation", "name":"Peer", "platform":"linux", "version":"1"
            }))
            .unwrap();
            let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
            client.bind_local(&machine).unwrap();
            let nav = Navigation {
                sessions: from_value(json!([
                    {"id":"main","projectId":"p","title":"Main","harnessId":"claude","createdAt":"1"},
                    {"id":"Garden","projectId":"p","title":"Garden","harnessId":"codex","createdAt":"2","serverId":"peer"}
                ]))
                .unwrap(),
                ..Default::default()
            };
            Self {
                machine,
                client,
                nav,
            }
        }

        fn source(&self) -> Option<(&Machine, &Client, &Navigation)> {
            Some((&self.machine, &self.client, &self.nav))
        }
    }

    #[test]
    fn files_uses_the_inspected_chat_before_info_loads_and_tracks_harness_changes() {
        let mut owner = Owner::new();
        let connection = owner.client.connection_id();
        let mut data = WorkspaceData::default();
        let mut harness = SessionHarness::default();
        let chat = Some("garden");

        assert!(harness.update(connection, chat, owner.source()));
        assert_eq!(harness.icon_id(chat, &data), Some("codex"));
        assert!(!harness.update(connection, chat, owner.source()));

        data.sessions = from_value(json!([
            {"id":"Garden","projectId":"p","harnessId":"codex"}
        ]))
        .unwrap();
        owner.nav.sessions[1].harness_id = "claude".into();
        assert!(harness.update(connection, chat, owner.source()));
        assert_eq!(harness.icon_id(chat, &data), Some("claude"));

        assert!(harness.update(connection, chat, None));
        assert_eq!(harness.icon_id(chat, &data), Some("codex"));
        assert_eq!(harness.icon_id(Some("other"), &data), None);
    }

    #[test]
    fn switching_sessions_or_reconnecting_cannot_keep_another_chats_artwork() {
        let owner = Owner::new();
        let original = owner.client.connection_id();
        let replacement = Owner::new().client.connection_id();
        let data = WorkspaceData::default();
        let mut harness = SessionHarness::default();

        for (connection, chat, expected) in [
            (original, Some("main"), Some("claude")),
            (original, Some("garden"), Some("codex")),
            (replacement, Some("garden"), None),
            (original, Some("garden"), Some("codex")),
            (original, None, None),
        ] {
            harness.update(connection, chat, owner.source());
            assert_eq!(harness.icon_id(chat, &data), expected);
        }
    }

    #[test]
    fn ambiguous_archived_foreign_or_invalid_navigation_clears_the_icon() {
        let original = Owner::new();
        let connection = original.client.connection_id();
        let data = WorkspaceData::default();
        let chat = Some("garden");
        let invalid: [fn(&mut Owner); 8] = [
            |o| o.nav.sessions.truncate(1),
            |o| o.nav.sessions[0].id = "GARDEN".into(),
            |o| o.nav.sessions[1].is_archived = true,
            |o| o.nav.sessions[1].server_id = Some("host".into()),
            |o| o.nav.sessions[1].harness_id.clear(),
            |o| o.nav.sessions[1].harness_id = " codex ".into(),
            |o| o.nav.sessions[1].harness_id = "co\ndex".into(),
            |o| {
                o.machine.id = "host".into();
                o.nav.sessions[1].server_id = None;
            },
        ];
        for invalidate in invalid {
            let mut harness = SessionHarness::default();
            let mut owner = original.clone();
            harness.update(connection, chat, owner.source());
            invalidate(&mut owner);
            assert!(harness.update(connection, chat, owner.source()));
            assert_eq!(harness.icon_id(chat, &data), None);
        }
    }
}
