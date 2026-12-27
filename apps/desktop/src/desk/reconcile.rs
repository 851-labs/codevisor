mod picker;

use super::{Content, Desk, ServerState, chats, documents, sidebar::visible_side_tab, workspace};
use crate::layout::{
    Layout, LocalTab,
    bindings::{Bindings, Resource},
};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Session, Workspace},
};
use gpui::{Context, Window};
use std::{
    cell::LazyCell,
    collections::{BTreeMap, HashMap, HashSet},
};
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
        let replaced = if refresh_layouts {
            self.state.runner_tabs.project(&self.client, &mut self.nav);
            self.finish_tab_removal(cx);
            self.sync_layouts()
        } else {
            false
        };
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
        self.prune_previews();
        replaced
    }

    pub(super) fn sync_layouts(&mut self) -> bool {
        let host = self.tab_host().then_some(self.machine.id.as_str());
        self.state.reconcile_tabs(
            &mut self.nav,
            host,
            self.client.runner_device().filter(|_| !self.loading),
            |id| self.opening_tabs.reserved(id),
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

impl ServerState {
    fn reconcile_tabs(
        &mut self,
        nav: &mut Navigation,
        server: Option<&str>,
        runner: Option<&str>,
        reserved: impl Fn(&str) -> bool,
        peer: impl Fn(&str) -> Option<ConnectionId>,
        mut remap: impl FnMut(&str, &str, &str),
    ) -> bool {
        if server.is_none() && runner.is_none() {
            return false;
        }
        let deleted = self.selected.take_if(|id| nav.workspace(id).is_none());
        let before = self.local_tabs.len();
        self.reconcile_pickers(nav, server, runner, reserved, &mut remap);
        LocalTab::project(&mut self.local_tabs, nav);
        let replaced = reconcile_layouts(nav, &mut self.layouts, server, peer, remap);
        self.ensure_picker(nav, server)
            || replaced
            || self.local_tabs.len() != before
            || deleted.is_some()
    }
}

pub(super) fn supported(pane: &Pane) -> bool {
    if pane.id.trim().is_empty() {
        return false;
    }
    match pane.provider_id.as_str() {
        "codevisor" => {
            matches!(
                pane.pane_type.as_str(),
                "chat" | "terminal" | "browser" | "file" | "markdown" | "review"
            ) || (cfg!(feature = "screen")
                && matches!(pane.pane_type.as_str(), "screen-sharing" | "simulator"))
        }
        "plugin-app" => desktop_browser::PluginAppResource::from_tab(pane).is_some(),
        provider => {
            LocalTab::matches(pane)
                || provider
                    .strip_prefix("plugin:")
                    .is_some_and(|id| desktop_browser::valid_plugin_pane(id, &pane.pane_type))
        }
    }
}

fn archived_empty_tab(ws: &Workspace, pane: &Pane) -> bool {
    ws.is_archived
        && pane.provider_id == "codevisor"
        && pane.pane_type == "new-tab"
        && !pane.id.trim().is_empty()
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
        let Some(ws) = workspaces.get(pane.workspace_id.as_str()) else {
            continue;
        };
        if !supported(pane) && !archived_empty_tab(ws, pane) {
            continue;
        }
        let tabs = panes.entry(&pane.workspace_id).or_default();
        if workspace::is_primary(ws, pane) {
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
    let sessions = LazyCell::new(|| session_index(&nav.sessions));
    let session = |id: &str| sessions.get(&id.to_ascii_lowercase()).copied().flatten();
    let mut replaced = false;
    for (id, tabs) in panes {
        let ws = workspaces[id];
        let layout = layouts.entry(id.into()).or_default();
        let bindings = if unique && !ws.is_archived && Some(ws.server_id.as_str()) == server {
            identities(ws, &tabs.panes, &peer)
        } else {
            None
        };
        for (old, new) in layout.bind_resources(bindings, &live) {
            remap(id, &old, &new);
            replaced = true;
        }
        let ids = tabs.panes.iter().map(|pane| pane.id.as_str());
        if projects.get(&ws.project_id.to_ascii_lowercase()) == Some(&true) {
            layout.reconcile_bot(ids, tabs.main);
        } else if server.is_some_and(|host| host != ws.server_id) {
            layout.reconcile(ids);
        } else {
            let by_id = LazyCell::new(|| {
                tabs.panes
                    .iter()
                    .map(|&p| (p.id.as_str(), p))
                    .collect::<HashMap<_, _>>()
            });
            layout.reconcile_visible(ids, tabs.main, |tab| {
                visible_side_tab(ws, tab, &by_id, session)
            });
        }
    }
    replaced
}

fn session_index(sessions: &[Session]) -> HashMap<String, Option<&Session>> {
    let mut index = HashMap::with_capacity(sessions.len());
    for session in sessions {
        index
            .entry(session.id.to_ascii_lowercase())
            .and_modify(|entry| *entry = None)
            .or_insert(Some(session));
    }
    index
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
