use super::{Content, Desk, chats, documents, workspace};
use crate::layout::{
    Layout,
    bindings::{Bindings, Resource},
};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
};
use gpui::{Context, Window};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

impl Desk {
    pub(super) fn reconcile(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.reconcile_navigation(true, window, cx) {
            self.save(cx);
        }
    }

    pub(super) fn reconcile_navigation(
        &mut self,
        refresh_layouts: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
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
        let replaced = refresh_layouts && self.sync_layouts();
        self.prune_previews();
        replaced
    }

    pub(super) fn sync_layouts(&mut self) -> bool {
        reconcile_layouts(
            &self.nav,
            &mut self.state.layouts,
            self.owner
                .instance()
                .is_some()
                .then_some(self.machine.id.as_str()),
            |server| {
                let client =
                    self.routes
                        .resource_client(&self.machine.id, &self.client, Some(server))?;
                let connection = client.connection_id();
                self.peers
                    .iter()
                    .any(|peer| {
                        peer.connection == connection
                            && peer.machine.id == server
                            && peer.desk.upgrade().is_some()
                    })
                    .then_some(connection)
            },
            |workspace, old, new| {
                self.history
                    .replace_pane(self.client.connection_id(), workspace, old, new)
            },
        )
    }
}

#[derive(Default)]
struct Tabs<'a> {
    panes: Vec<&'a Pane>,
    main: Option<&'a str>,
}

fn reconcile_layouts(
    nav: &Navigation,
    layouts: &mut BTreeMap<String, Layout>,
    server: Option<&str>,
    peer: impl Fn(&str) -> Option<ConnectionId>,
    mut remap: impl FnMut(&str, &str, &str),
) -> bool {
    let workspaces: HashMap<_, _> = nav
        .workspaces
        .iter()
        .map(|ws| (ws.id.as_str(), ws))
        .collect();
    let mut panes = HashMap::<&str, Tabs>::new();
    let mut live = HashSet::with_capacity(nav.panes.len());
    let mut unique = workspaces.len() == nav.workspaces.len();
    for pane in &nav.panes {
        unique &= live.insert(pane.id.as_str());
        let tabs = panes.entry(&pane.workspace_id).or_default();
        if workspaces
            .get(pane.workspace_id.as_str())
            .is_some_and(|ws| workspace::is_primary(ws, pane))
        {
            tabs.main = Some(&pane.id);
            tabs.panes.insert(0, pane);
        } else {
            tabs.panes.push(pane);
        }
    }

    let mut projects = HashMap::new();
    for project in &nav.projects {
        projects
            .entry(project.id.to_ascii_lowercase())
            .or_insert(project.is_bot);
    }
    layouts.retain(|id, _| panes.contains_key(id.as_str()));
    let mut replaced = false;
    for (id, tabs) in panes {
        let layout = layouts.entry(id.into()).or_default();
        let bindings = workspaces
            .get(id)
            .filter(|ws| unique && !ws.is_archived && Some(ws.server_id.as_str()) == server)
            .and_then(|ws| identities(ws, &tabs.panes, &peer));
        for (old, new) in layout.bind_resources(bindings, &live) {
            remap(id, &old, &new);
            replaced = true;
        }
        let ids = tabs.panes.iter().map(|pane| pane.id.as_str());
        let bot = workspaces
            .get(id)
            .and_then(|ws| projects.get(&ws.project_id.to_ascii_lowercase()));
        if bot == Some(&true) {
            layout.reconcile_bot(ids, tabs.main);
        } else {
            layout.reconcile(ids);
        }
    }
    replaced
}

fn identities(
    ws: &Workspace,
    panes: &[&Pane],
    peer: &impl Fn(&str) -> Option<ConnectionId>,
) -> Option<Bindings> {
    let mut bindings = None;
    for &pane in panes {
        if pane.id.is_empty() {
            continue;
        }
        let (resource, connection) = if let Some(session) = pane.session_id() {
            let Ok(id) = Uuid::parse_str(session) else {
                continue;
            };
            let connection = match pane.resource_server_id.as_deref() {
                None => None,
                Some(origin) if origin == ws.server_id => None,
                Some(origin) => {
                    let Some(connection) = peer(origin) else {
                        continue;
                    };
                    Some(connection)
                }
            };
            (Resource::Session(id), connection)
        } else if let Some(key) = workspace::terminal_key(pane, &ws.server_id)
            && desktop_terminal::ShellTarget::accepts_key(key)
        {
            (Resource::Terminal(key.to_owned()), None)
        } else {
            continue;
        };
        bindings
            .get_or_insert_with(|| Bindings::new(&ws.project_id, &ws.created_at))
            .add(&pane.id, resource, pane.checkout_id.as_deref(), connection);
    }
    bindings
}

#[cfg(test)]
mod tests;
