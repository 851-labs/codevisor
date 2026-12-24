use super::{ClosedPane, LocalTab, Pane, Subagent, Target, chat::Chat, mounted};
use crate::{desk::Content, profile::ServerState};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
};

pub(super) struct Saved {
    agent: Subagent,
    connection: ConnectionId,
}

impl Saved {
    pub(super) fn capture(
        pane: &Pane,
        tabs: &[LocalTab],
        connection: ConnectionId,
        view: Option<&Content>,
    ) -> Option<Self> {
        let agent = descriptor(pane, tabs)?;
        if let Some(view) = view
            && !matches!(view, Content::Subagent(current, owner, _) if current == agent && *owner == connection)
        {
            return None;
        }
        Some(Self {
            agent: agent.clone(),
            connection,
        })
    }

    pub(super) fn resolve(
        &self,
        workspace: &Workspace,
        state: &ServerState,
        nav: &Navigation,
        (connection, server, owner): (ConnectionId, &str, &Navigation),
    ) -> Option<Target> {
        if connection != self.connection
            || nav
                .project(&workspace.project_id)
                .is_some_and(|project| project.is_bot)
        {
            return None;
        }
        let layout = state.layouts.get(&workspace.id)?;
        let parent = mounted(workspace, layout, nav).find(|pane| {
            pane.session_id() == Some(self.agent.parent.as_str())
                && pane.resource_server_id == self.agent.server
        })?;
        let session = Chat::new(parent, &workspace.server_id)?.live_session(server, owner)?;
        if server == workspace.server_id
            && session
                .workspace_id
                .as_deref()
                .is_some_and(|id| !id.eq_ignore_ascii_case(&workspace.id))
        {
            return None;
        }

        let tabs = &state.local_tabs;
        let exists = tabs.iter().any(|tab| {
            tab.workspace == workspace.id
                && tab
                    .subagent
                    .as_ref()
                    .is_some_and(|agent| agent.same_task(&self.agent))
        });
        if !exists {
            return Some(Target::Subagent(self.agent.clone()));
        }
        mounted(workspace, layout, nav)
            .find(|pane| descriptor(pane, tabs).is_some_and(|agent| agent.same_task(&self.agent)))
            .map(|pane| Target::Select(pane.id.clone()))
    }
}

fn descriptor<'a>(pane: &Pane, tabs: &'a [LocalTab]) -> Option<&'a Subagent> {
    if !LocalTab::is_subagent(pane) || pane.resource_kind.as_deref() != Some("tool") {
        return None;
    }
    let agent = tabs
        .iter()
        .find(|tab| tab.id == pane.id && tab.workspace == pane.workspace_id)?
        .subagent
        .as_ref()?;
    if agent.parent.trim().is_empty()
        || agent.tool_call_id.trim().is_empty()
        || agent.server.as_ref().is_some_and(|id| id.trim().is_empty())
        || pane.resource_id.as_deref() != Some(agent.tool_call_id.as_str())
        || pane.resource_server_id != agent.server
    {
        return None;
    }
    Some(agent)
}

impl ClosedPane {
    pub(super) fn add_subagent(
        &self,
        state: &mut ServerState,
        workspace: &str,
        agent: Subagent,
    ) -> Option<String> {
        let layout = state.layouts.get_mut(workspace)?;
        let mut tab = LocalTab::new(workspace);
        tab.subagent = Some(agent);
        layout.add_local(&tab, None, true).ok()?;
        self.place(layout, &tab.id);
        let id = tab.id.clone();
        state.local_tabs.push(tab);
        Some(id)
    }
}
