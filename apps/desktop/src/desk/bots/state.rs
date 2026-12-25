use super::Desk;
use desktop_chat::BotState;
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
};
use gpui::App;

fn classify(nav: &Navigation, id: &str, available: bool, archived: Option<bool>) -> BotState {
    let session = nav.session(id);
    let home = nav.workspaces.iter().find(|ws| {
        ws.main_session_id
            .as_deref()
            .is_some_and(|main| main.eq_ignore_ascii_case(id))
    });
    let project = home
        .map(|ws| ws.project_id.as_str())
        .or_else(|| session.map(|chat| chat.project_id.as_str()))
        .and_then(|id| nav.project(id));
    if archived.is_some() || project.is_some_and(|p| p.is_bot) && home.is_some() {
        return match archived {
            _ if home.is_some_and(|ws| ws.is_archived)
                || session.is_some_and(|chat| chat.is_archived) =>
            {
                BotState::Archived
            }
            Some(true) => BotState::Archived,
            Some(false) if available => BotState::Active,
            _ => BotState::Loading,
        };
    }
    if project.is_some_and(|p| !p.is_bot)
        || session.is_some_and(|chat| {
            chat.created_by_agent_id.is_some() || chat.forked_from_agent_id.is_some()
        })
    {
        BotState::Ordinary
    } else {
        BotState::Loading
    }
}

impl Desk {
    pub(in crate::desk) fn archived_helper_bot<'a>(
        &'a self,
        workspace: &Workspace,
        cx: &App,
    ) -> Option<(&'a str, bool)> {
        if !workspace.is_archived || self.loading || self.offline.is_some() {
            return None;
        }
        let sidebar = self.bot_sidebar.read(cx);
        let owner = sidebar.project_bot(&self.machine.id, &workspace.project_id)?;
        if owner.connection != self.client.connection_id()
            || sidebar
                .is_archived_on(&self.machine.id, workspace.main_session_id.as_deref()?)
                .is_some()
        {
            return None;
        }
        let home = self
            .nav
            .bot_helper_home(&self.machine.id, workspace, [owner.session_id])?;
        Some((&home.id, owner.is_archived))
    }

    pub(in crate::desk) fn helper_home<'a>(
        &'a self,
        workspace: &Workspace,
        cx: &App,
    ) -> Option<&'a str> {
        if workspace.is_archived {
            let (id, archived) = self.archived_helper_bot(workspace, cx)?;
            return (!archived).then_some(id);
        }
        if self.loading || self.offline.is_some() {
            return None;
        }
        let current = self.client.connection_id();
        let sessions = self
            .bot_sidebar
            .read(cx)
            .bot_sessions()
            .filter_map(|(connection, id)| (connection == current).then_some(id));
        self.nav
            .bot_helper_home(&self.machine.id, workspace, sessions)
            .map(|bot| bot.id.as_str())
    }

    fn local_bot_state(&self, session: &str, cx: &App) -> BotState {
        let archived = self
            .bot_sidebar
            .read(cx)
            .is_archived_on(&self.machine.id, session);
        if archived.is_none()
            && let Some(chat) = self.nav.session(session)
            && !chat.is_archived
            && let Some(workspace) = chat
                .workspace_id
                .as_deref()
                .and_then(|id| self.nav.workspace(id))
            && workspace
                .main_session_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(session))
            && self.helper_home(workspace, cx).is_some()
        {
            return BotState::Ordinary;
        }
        classify(
            &self.nav,
            session,
            !self.loading && self.offline.is_none(),
            archived,
        )
    }

    pub(in crate::desk) fn bot_state_on(
        &self,
        connection: ConnectionId,
        session: &str,
        cx: &App,
    ) -> BotState {
        if self.client.connection_id() == connection {
            return self.local_bot_state(session, cx);
        }
        self.peer(connection).map_or(BotState::Loading, |other| {
            other.read(cx).local_bot_state(session, cx)
        })
    }

    pub(in crate::desk) fn sync_bot_outboxes(&self, cx: &mut App) {
        desktop_chat::sync_bot_states(
            self.client.connection_id(),
            |session, cx| self.local_bot_state(session, cx),
            cx,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_live_workspace_does_not_override_its_archived_bot_or_unavailable_machine() {
        let mut nav = Navigation::default();
        nav.projects.push(
            serde_json::from_value(json!({"id":"bot","name":"Bot","locations":[],"isBot":true}))
                .unwrap(),
        );
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id":"home","projectId":"bot","serverId":"machine","name":"Bot","handle":"helper",
                "mainSessionId":"session","isArchived":false,"createdAt":"2026-03-12"
            }))
            .unwrap(),
        );
        assert_eq!(classify(&nav, "session", true, None), BotState::Loading);
        assert_eq!(
            classify(&nav, "session", true, Some(true)),
            BotState::Archived
        );
        assert_eq!(
            classify(&nav, "SESSION", true, Some(false)),
            BotState::Active
        );
        assert_eq!(
            classify(&nav, "session", false, Some(false)),
            BotState::Loading
        );
        nav.workspaces[0].is_archived = true;
        assert_eq!(
            classify(&nav, "session", true, Some(false)),
            BotState::Archived
        );
        nav.projects[0].is_bot = false;
        assert_eq!(classify(&nav, "session", true, None), BotState::Ordinary);
    }
}
