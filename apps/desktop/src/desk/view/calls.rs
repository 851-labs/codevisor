use super::Desk;
use crate::desk::workspace::is_primary;
use desktop_bots::BotDestination;
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
};
use desktop_voice::{CallLauncher, CallTarget};
use gpui::{AnyElement, App, Context};

impl Desk {
    pub(in crate::desk) fn bind_call_notice(
        chat: &mut desktop_chat::ChatPane,
        desk: gpui::WeakEntity<Self>,
    ) {
        chat.set_bot_notice(move |session, cx| {
            let current = desk.upgrade()?;
            let active = current.read(cx);
            active
                .calls
                .read(cx)
                .failure_for(&active.machine.id, session)?;
            let desk = desk.clone();
            active.bot_call(cx)?.failure_notice(
                &active.calls,
                session,
                move |cx| desk.upgrade()?.read(cx).bot_call(cx),
                cx,
            )
        });
    }

    pub(super) fn bot_call_controls(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if !self.features.read(cx).voice() {
            return None;
        }
        let launcher = self.bot_call(cx)?;
        let desk = cx.weak_entity();
        let sidebar = self.bot_sidebar.downgrade();
        launcher.button(
            &self.calls,
            move |cx| desk.upgrade()?.read(cx).bot_call(cx),
            move |target, cx| {
                sidebar.upgrade()?.update(cx, |sidebar, cx| {
                    sidebar.call_portrait_on(&target.server_id, &target.session_id, cx)
                })
            },
            cx,
        )
    }

    fn bot_call(&self, cx: &App) -> Option<CallLauncher> {
        let bots = self.bots.as_ref()?;
        let enabled = self.features.read(cx).voice();
        if !self.visible
            || self.modal_open()
            || self.loading
            || self.offline.is_some()
            || self.restoring_selection()
            || (self.client.is_relayed() && !self.routes.approved(&self.machine.id, &self.client))
        {
            return None;
        }

        let pane = self.current()?;
        if !self.layout()?.active()?.contains(&pane.id) {
            return None;
        }
        let workspace = self.workspace()?;
        let bot = bots.sidebar.read(cx).selected_home(workspace)?;
        let session = bot_session(&self.nav, workspace, pane, &self.machine.id)?;
        let target = call_target(&bot, self.client.connection_id(), session)?;
        Some(
            CallLauncher::for_bot(self.client.clone(), bot.id, target, enabled)
                .with_installation(&self.installation),
        )
    }
}

fn bot_session<'a>(
    nav: &'a Navigation,
    workspace: &Workspace,
    focus: &Pane,
    machine: &str,
) -> Option<&'a str> {
    if workspace.is_archived
        || workspace.server_id != machine
        || !workspace.id.eq_ignore_ascii_case(&focus.workspace_id)
        || !nav
            .panes_for(&workspace.id)
            .any(|pane| is_primary(workspace, pane))
        || !nav.project(&workspace.project_id)?.is_bot
    {
        return None;
    }
    let session = nav.main_session(workspace)?;
    if session.is_archived
        || session
            .server_id
            .as_deref()
            .is_some_and(|server| server != machine)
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
    session: &str,
) -> Option<CallTarget> {
    if bot.is_archived
        || bot.connection != desk_connection
        || !bot.session_id.eq_ignore_ascii_case(session)
    {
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
    fn a_replaced_or_foreign_primary_in_navigation_invalidates_the_home_bot() {
        let mut nav = navigation();
        let primary = nav.panes[0].clone();
        let selected =
            |nav: &Navigation| bot_session(nav, &nav.workspaces[0], &primary, "desk").is_some();
        assert!(selected(&nav));
        nav.panes[0].resource_id = Some("agent".into());
        assert!(!selected(&nav));
        nav.panes[0].resource_id = None;
        nav.panes[0].resource_kind = None;
        assert!(!selected(&nav));
        nav.panes[0] = primary.clone();
        nav.panes[0].resource_server_id = Some("peer".into());
        assert!(!selected(&nav));
    }

    #[test]
    fn a_thread_presented_agent_or_side_chat_keeps_the_bot_as_the_call_target() {
        let nav = navigation();
        let mut focus = nav.panes[0].clone();
        let selected = |pane: &Pane| bot_session(&nav, &nav.workspaces[0], pane, "desk");
        assert_eq!(selected(&focus), Some("Chat"));
        focus.resource_id = Some("bundled-helper".into());
        assert_eq!(selected(&focus), Some("Chat"));
        focus.resource_server_id = Some("peer".into());
        assert_eq!(selected(&focus), Some("Chat"));
        focus.id = "side".into();
        assert_eq!(selected(&focus), Some("Chat"));
        focus.workspace_id = "other".into();
        assert!(selected(&focus).is_none());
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
        nav.sessions[0].server_id = Some("other".into());
        assert!(!eligible(&nav));
        nav.sessions[0].server_id = Some("desk".into());
        assert!(eligible(&nav));
        nav.sessions[0].workspace_id = Some("other".into());
        assert!(!eligible(&nav));
        nav.sessions[0].workspace_id = None;
        assert!(eligible(&nav));
        nav.projects[0].is_bot = false;
        assert!(!eligible(&nav));
    }

    #[test]
    fn only_the_selected_home_session_on_the_current_connection_can_take_a_call() {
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
        assert_eq!(call_target(&bot, original, "CHAT").unwrap().name, "Helper");
        assert!(call_target(&bot, original, "helper").is_none());
        assert!(call_target(&bot, replacement, "chat").is_none());
        bot.is_archived = true;
        assert!(call_target(&bot, original, "chat").is_none());
    }
}
