use super::{Content, Desk, chats, documents, workspace};
use crate::layout::Layout;
use desktop_core::navigation::Navigation;
use gpui::{Context, Window};
use std::collections::{BTreeMap, HashMap};

impl Desk {
    pub(super) fn reconcile(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.reconcile_navigation(true, window, cx);
    }

    pub(super) fn reconcile_navigation(
        &mut self,
        refresh_layouts: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.transcripts.retain(&self.machine.id, &self.nav);
        self.sync_agent_pages(cx);
        if refresh_layouts {
            self.state.runner_tabs.project(&self.client, &mut self.nav);
            self.finish_tab_removal(cx);
            crate::layout::LocalTab::project(&mut self.state.local_tabs, &mut self.nav);
        }
        if let Some(id) = self.state.selected.as_ref()
            && self.nav.workspace(id).is_none()
        {
            self.state.selected = None;
        }
        let archived = self
            .nav
            .workspaces
            .iter()
            .filter(|ws| ws.is_archived)
            .map(|ws| ws.id.as_str())
            .collect::<std::collections::HashSet<_>>();
        self.sent_sessions.retain(|session| {
            self.nav
                .session(session)
                .is_none_or(|s| s.agent_session_id.as_deref().is_none_or(str::is_empty))
        });
        self.views.retain(|id, content| {
            let pane = self
                .bot_pages
                .pane(id)
                .or_else(|| self.nav.pane(id))
                .filter(|pane| !archived.contains(pane.workspace_id.as_str()));
            if let Content::New(launcher) = content {
                let local = pane.filter(|p| {
                    p.resource_server_id
                        .as_ref()
                        .is_none_or(|id| *id == self.machine.id)
                });
                let started =
                    local.is_some_and(|pane| chats::started(&self.nav, &self.machine.id, pane));
                return launcher.update(cx, |view, cx| {
                    if !view.reconcile_pane(local, cx) {
                        return false;
                    }
                    if let Some(pane) = local
                        && let Some(session) = pane.session_id().and_then(|id| self.nav.session(id))
                    {
                        view.check_prepared(pane, session, window, cx);
                    }
                    !started || view.retain_on_start(cx)
                });
            }
            let connection = match content {
                Content::Chat(_, chat) => Some(chat.read(cx).connection_id()),
                Content::Subagent(_, connection, _) | Content::DormantChat(_, connection) => {
                    Some(*connection)
                }
                _ => None,
            };
            if let (Some(connection), Some(pane)) = (connection, pane) {
                let destination = self.routes.resource_client(
                    &self.machine.id,
                    &self.client,
                    pane.resource_server_id.as_deref(),
                );
                if destination.is_none_or(|client| client.connection_id() != connection) {
                    return false;
                }
            }
            pane.is_some_and(|pane| {
                if let Content::File(previous, file) = content {
                    let Some(root) = self
                        .nav
                        .workspace(&pane.workspace_id)
                        .and_then(|workspace| self.nav.directory(workspace, Some(pane)))
                    else {
                        return false;
                    };
                    if !file.read(cx).in_directory(root) {
                        return false;
                    }
                    if let Some(path) = documents::retarget(previous, pane)
                        && file.update(cx, |file, cx| file.navigate(path, window, cx))
                    {
                        *previous = pane.clone();
                    }
                }
                content.matches(pane)
            })
        });
        self.state.previews.retain(|ws, preview| {
            preview.matches(&self.nav, ws) && !archived.contains(ws.as_str())
        });
        self.state.plugin_owners.retain(|id, _| {
            self.nav
                .pane(id)
                .is_some_and(|p| p.provider_id == "plugin-app")
        });
        self.live_titles.retain(|id, _| self.views.contains_key(id));
        self.browser_tabs.retain(&self.views);
        self.metadata.retain(&self.views);
        #[cfg(feature = "screen")]
        self.apply_screen_metadata(cx);
        if refresh_layouts {
            reconcile_layouts(&self.nav, &mut self.state.layouts);
        }
        self.prune_previews();
    }
}

#[derive(Default)]
struct Tabs<'a> {
    ids: Vec<&'a str>,
    main: Option<&'a str>,
}

fn reconcile_layouts(nav: &Navigation, layouts: &mut BTreeMap<String, Layout>) {
    let workspaces: HashMap<_, _> = nav
        .workspaces
        .iter()
        .map(|ws| (ws.id.as_str(), ws))
        .collect();
    let mut panes = HashMap::<&str, Tabs>::new();
    for pane in &nav.panes {
        let tabs = panes.entry(&pane.workspace_id).or_default();
        if workspaces
            .get(pane.workspace_id.as_str())
            .is_some_and(|ws| workspace::is_primary(ws, pane))
        {
            tabs.main = Some(&pane.id);
            tabs.ids.insert(0, &pane.id);
        } else {
            tabs.ids.push(&pane.id);
        }
    }

    let mut projects = HashMap::new();
    for project in &nav.projects {
        projects
            .entry(project.id.to_ascii_lowercase())
            .or_insert(project.is_bot);
    }
    layouts.retain(|id, _| panes.contains_key(id.as_str()));
    for (id, tabs) in panes {
        let layout = layouts.entry(id.into()).or_default();
        let bot = workspaces
            .get(id)
            .and_then(|ws| projects.get(&ws.project_id.to_ascii_lowercase()));
        if bot == Some(&true) {
            layout.reconcile_bot(tabs.ids, tabs.main);
        } else {
            layout.reconcile(tabs.ids);
        }
    }
}

#[cfg(test)]
mod tests;
