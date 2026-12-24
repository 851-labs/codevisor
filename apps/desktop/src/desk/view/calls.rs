use super::Desk;
use crate::desk::{Content, workspace::is_primary};
use desktop_bots::BotDestination;
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
};
use desktop_voice::{CallLauncher, CallTarget};
use gpui::{AnyElement, App, Context, EntityId};

impl Desk {
    pub(super) fn bot_call_controls(&self, cx: &Context<Self>) -> Vec<AnyElement> {
        let Some((chat, launcher)) = self.bot_call(cx) else {
            return Vec::new();
        };
        let desk = cx.weak_entity();
        let sidebar = self.bot_sidebar.downgrade();
        launcher.controls(
            &self.calls,
            move |cx| {
                let (current, launcher) = desk.upgrade()?.read(cx).bot_call(cx)?;
                (current == chat).then_some(launcher)
            },
            move |target, cx| {
                sidebar.upgrade()?.update(cx, |sidebar, cx| {
                    sidebar.call_portrait_on(&target.server_id, &target.session_id, cx)
                })
            },
            cx,
        )
    }

    fn bot_call(&self, cx: &App) -> Option<(EntityId, CallLauncher)> {
        let bots = self.bots.as_ref()?;
        let enabled = self.features.read(cx).voice();
        if !enabled
            || !self.visible
            || self.modal_open()
            || self.loading
            || self.offline.is_some()
            || self.presented_agent().is_some()
            || (self.client.is_relayed() && !self.routes.approved(&self.machine.id, &self.client))
        {
            return None;
        }

        let pane = self.current()?;
        if !self.layout()?.active()?.contains(&pane.id) {
            return None;
        }
        let session = bot_session(&self.nav, self.workspace()?, pane, &self.machine.id)?;
        let Content::Chat(id, view) = self.views.get(&pane.id)? else {
            return None;
        };
        let chat = view.read(cx);
        if !id.eq_ignore_ascii_case(session)
            || !chat.session_id().eq_ignore_ascii_case(session)
            || !chat.can_call_bot(cx)
        {
            return None;
        }

        let bot = bots
            .sidebar
            .read(cx)
            .session_destination(Some(&self.machine.id), session)?;
        let target = call_target(&bot, self.client.connection_id(), chat.connection_id())?;
        Some((
            view.entity_id(),
            CallLauncher::for_bot(self.client.clone(), bot.id, target, enabled),
        ))
    }
}

fn bot_session<'a>(
    nav: &'a Navigation,
    workspace: &Workspace,
    pane: &Pane,
    machine: &str,
) -> Option<&'a str> {
    if workspace.is_archived
        || workspace.server_id != machine
        || !is_primary(workspace, pane)
        || !nav.project(&workspace.project_id)?.is_bot
    {
        return None;
    }
    let session = nav.main_session(workspace)?;
    if session.is_archived
        || !session
            .project_id
            .eq_ignore_ascii_case(&workspace.project_id)
        || session
            .workspace_id
            .as_deref()
            .is_some_and(|id| !id.eq_ignore_ascii_case(&workspace.id))
    {
        return None;
    }
    Some(&session.id)
}

fn call_target(
    bot: &BotDestination<'_>,
    desk_connection: ConnectionId,
    chat_connection: ConnectionId,
) -> Option<CallTarget> {
    if bot.is_archived || bot.connection != desk_connection || bot.connection != chat_connection {
        return None;
    }
    Some(CallTarget {
        server_id: bot.machine_id.into(),
        session_id: bot.session_id.into(),
        name: bot.name.into(),
        is_archived: bot.is_archived,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;
    use serde_json::json;

    fn navigation() -> Navigation {
        serde_json::from_value(json!({
            "eventCursor": 0, "checkouts": [],
            "projects": [{"id":"bot", "name":"Bot", "locations":[], "isBot":true}],
            "workspaces": [{
                "id":"home", "projectId":"bot", "serverId":"desk", "mainSessionId":"CHAT",
                "name":"Workspace", "handle":"home", "createdAt":"", "isArchived":false
            }],
            "sessions": [{
                "id":"Chat", "projectId":"BOT", "workspaceId":"HOME",
                "title":"Conversation", "harnessId":"test", "createdAt":""
            }],
            "panes": [{
                "id":"primary", "workspaceId":"home", "providerId":"codevisor", "paneType":"chat",
                "resourceKind":"session", "resourceId":"chat", "title":"Bot", "revision":1, "createdAt":""
            }]
        })).unwrap()
    }

    #[test]
    fn an_agent_launcher_or_foreign_chat_in_the_primary_pane_cannot_call_the_home_bot() {
        let nav = navigation();
        let mut pane = nav.panes[0].clone();
        let selected = |pane: &Pane| bot_session(&nav, &nav.workspaces[0], pane, "desk");
        assert_eq!(selected(&pane), Some("Chat"));
        pane.resource_id = Some("agent".into());
        assert_eq!(selected(&pane), None);
        pane.resource_id = None;
        pane.resource_kind = None;
        assert_eq!(selected(&pane), None);
        pane = nav.panes[0].clone();
        pane.resource_server_id = Some("peer".into());
        assert_eq!(selected(&pane), None);
    }

    #[test]
    fn the_main_session_must_still_belong_to_a_live_bot_workspace() {
        let mut nav = navigation();
        let eligible = |nav: &Navigation| {
            bot_session(nav, &nav.workspaces[0], &nav.panes[0], "desk").is_some()
        };
        assert!(eligible(&nav));
        nav.workspaces[0].is_archived = true;
        assert!(!eligible(&nav));
        nav.workspaces[0].is_archived = false;
        nav.sessions[0].is_archived = true;
        assert!(!eligible(&nav));
        nav.sessions[0].is_archived = false;
        nav.sessions[0].workspace_id = Some("other".into());
        assert!(!eligible(&nav));
        nav.sessions[0].workspace_id = None;
        assert!(eligible(&nav));
        nav.projects[0].is_bot = false;
        assert!(!eligible(&nav));
    }

    #[test]
    fn the_roster_supplies_the_call_name_only_on_the_same_live_connection_as_the_chat() {
        let connection = || {
            Client::new("http://127.0.0.1", None)
                .unwrap()
                .connection_id()
        };
        let original = connection();
        let replacement = connection();
        let mut bot = BotDestination {
            machine_id: "desk",
            machine_name: "Desktop",
            connection: original,
            id: "bot",
            name: "Helper",
            session_id: "chat",
            is_archived: false,
        };
        assert_eq!(
            call_target(&bot, original, original).unwrap().name,
            "Helper"
        );
        assert!(call_target(&bot, original, replacement).is_none());
        assert!(call_target(&bot, replacement, original).is_none());
        assert!(call_target(&bot, replacement, replacement).is_none());
        bot.is_archived = true;
        assert!(call_target(&bot, original, original).is_none());
    }
}
