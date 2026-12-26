mod placement;
use super::{BrowserRoute, Content, Desk, Direction, Pane, Placement, Tab};
use crate::shell::Routes;
use desktop_browser::{PluginAppResource as Resource, PluginDisplayMode as Mode};
use desktop_chat::ChatPane;
use desktop_core::Client;
use desktop_transcript::{PluginAppRequest, PluginTab};
use gpui::{Context, Entity, EntityId, Window};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct AppTabs {
    opening: HashMap<String, Opening>,
    returning: HashMap<String, String>,
}

struct Opening {
    workspace: String,
    owner: String,
    resource: Resource,
}

fn resource_for(pane: &Pane, machine: &str) -> Option<Resource> {
    let mut app = Resource::from_tab(pane)?;
    app.machine_id.get_or_insert_with(|| machine.to_owned());
    Some(app)
}

fn client_for(client: &Client, machine: &str, routes: &Routes, app: &Resource) -> Option<Client> {
    let peer = app.machine_id.as_deref()?;
    routes.resource_client(machine, client, Some(peer))
}

fn plugin_owner(
    pane: &Pane,
    client: &Client,
    machine: &str,
    routes: &Routes,
) -> Option<(Client, String)> {
    if let Some(id) = pane.provider_id.strip_prefix("plugin:") {
        return desktop_browser::valid_plugin_pane(id, &pane.pane_type)
            .then(|| (client.clone(), id.to_owned()));
    }
    let app = resource_for(pane, machine)?;
    Some((client_for(client, machine, routes, &app)?, app.server_id))
}

fn owner_chat<'a>(panes: impl Iterator<Item = &'a Pane>, owner: Option<&str>) -> Option<&'a Pane> {
    let mut chats = panes.filter(|p| {
        p.session_id()
            .is_some_and(|id| owner.is_none_or(|wanted| id == wanted))
    });
    let chat = chats.next()?;
    chats.next().is_none().then_some(chat)
}

impl Desk {
    pub(in crate::desk) fn plugin_owner(&self, pane: &Pane) -> Option<(Client, String)> {
        plugin_owner(pane, &self.client, &self.machine.id, &self.routes)
    }

    pub(super) fn browser_client(&self, pane: &Pane) -> Option<Client> {
        if pane.provider_id != "plugin-app" {
            return Some(self.client.clone());
        }
        Some(self.plugin_owner(pane)?.0)
    }

    pub(in crate::desk) fn configure_chat(
        &self,
        view: &Entity<ChatPane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(machine) = self.machine_for(view.read(cx).connection_id()) else {
            return;
        };
        let routes = self.routes.clone();
        let host = self.machine.id.clone();
        let client = self.client.clone();
        view.update(cx, |pane, cx| {
            pane.set_plugin_client_resolver(
                move |id, _| routes.resource_client(&host, &client, Some(id)),
                cx,
            );
            pane.set_browser_preview_enabled(machine.supports("live-preview-v1"), window, cx);
        });
        #[cfg(feature = "screen")]
        self.configure_computer(view, machine, window, cx);
    }

    pub(in crate::desk) fn update_plugin_routes(
        &mut self,
        routes: Routes,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let previous = std::mem::replace(&mut self.routes, routes);
        let changed = |app: &Resource| {
            let id = |routes: &Routes| {
                client_for(&self.client, &self.machine.id, routes, app).map(|c| c.connection_id())
            };
            id(&previous) != id(&self.routes)
        };
        let mut reload = false;
        let mut guests_changed = false;
        for pane in &self.nav.panes {
            let session_route = |routes: &Routes| {
                routes
                    .resource_client(
                        &self.machine.id,
                        &self.client,
                        pane.resource_server_id.as_deref(),
                    )
                    .map(|client| client.connection_id())
            };
            let moved = (pane.session_id().is_some() || crate::layout::LocalTab::is_subagent(pane))
                && session_route(&previous) != session_route(&self.routes);
            if moved || resource_for(pane, &self.machine.id).is_some_and(|app| changed(&app)) {
                guests_changed |= moved;
                self.views.remove(&pane.id);
                reload = true;
            }
        }
        for view in self.views.values() {
            if let Content::Chat(_, view) = view {
                self.configure_chat(view, w, cx);
            }
        }
        if reload {
            if guests_changed && !self.loading && self.sync_layouts() {
                self.save(cx);
            }
            self.browser_tabs.retain(&self.views);
            self.show(false, w, cx);
        }
    }

    fn app_split(&self, source: &str) -> Option<(String, Direction)> {
        Direction::Right
            .can_split(self.pane_size(source)?)
            .then(|| (source.into(), Direction::Right))
    }

    pub(in crate::desk) fn open_plugin_app(
        &mut self,
        source: &str,
        key: EntityId,
        request: PluginAppRequest,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(Content::Chat(session, view)) = self.views.get(source) else {
            return false;
        };
        let Some(ws) = self.workspace().filter(|ws| !ws.is_archived) else {
            return false;
        };
        if view.entity_id() != key
            || !self.visible
            || self.modal_open()
            || !self
                .layout()
                .and_then(|l| l.active())
                .is_some_and(|tree| tree.contains(source))
            || !self
                .displayed_pane(source)
                .is_some_and(|p| p.workspace_id == ws.id && p.session_id() == Some(session))
        {
            return false;
        }
        let resource = request.resource();
        let Some(client) = client_for(&self.client, &self.machine.id, &self.routes, resource)
        else {
            return false;
        };
        let Some(destination) = placement::destination(
            self.nav.panes_for(&ws.id),
            &self.machine.id,
            &request,
            client.connection_id(),
        ) else {
            return false;
        };
        let apps = &self.browser_tabs.apps;
        if let placement::Destination::Existing(id) = destination {
            if apps.returning.contains_key(&id)
                || self
                    .state
                    .plugin_owners
                    .get(&id)
                    .is_some_and(|id| id != session)
            {
                return false;
            }
            self.state.plugin_owners.insert(id.clone(), session.clone());
            self.defer_reveal_plugin(id, w, cx);
            return true;
        }
        if let Some(request) = apps
            .opening
            .values()
            .find(|item| item.workspace == ws.id && item.resource.view_id == resource.view_id)
        {
            return request.owner == *session && &request.resource == resource;
        }
        let workspace = ws.id.clone();
        let split = self.app_split(source);
        let id = Uuid::new_v4().to_string();
        let tab = Tab::app(resource);
        self.browser_tabs.apps.opening.insert(
            id.clone(),
            Opening {
                workspace: workspace.clone(),
                owner: session.clone(),
                resource: resource.clone(),
            },
        );
        self.upsert(workspace, id, tab, Placement::Focus(split), w, cx);
        true
    }

    fn defer_reveal_plugin(&self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(target) = self.nav.pane(&id).cloned() else {
            return;
        };
        let Some(client) = self.browser_client(&target) else {
            return;
        };
        let weak = cx.weak_entity();
        window.defer(cx, move |w, cx| {
            let _ = weak.update(cx, |desk, cx| {
                if desk.visible
                    && !desk.modal_open()
                    && desk.nav.pane(&id) == Some(&target)
                    && desk
                        .workspace()
                        .is_some_and(|ws| !ws.is_archived && ws.id == target.workspace_id)
                    && desk
                        .browser_client(&target)
                        .is_some_and(|current| current.connection_id() == client.connection_id())
                    && !desk.browser_tabs.apps.returning.contains_key(&id)
                {
                    desk.reveal_pane(&target, None, w, cx);
                }
            });
        });
    }
}

impl Desk {
    pub(in crate::desk) fn finish_plugin_open(
        &mut self,
        id: &str,
        result: Option<&Pane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(open) = self.browser_tabs.apps.opening.remove(id) else {
            return;
        };
        if result.or_else(|| self.nav.pane(id)).is_some_and(|pane| {
            pane.id == id
                && pane.workspace_id == open.workspace
                && resource_for(pane, &self.machine.id).as_ref() == Some(&open.resource)
        }) {
            self.state.plugin_owners.insert(id.into(), open.owner);
        } else if let Some(view) = self.views.values().find_map(|view| match view {
            Content::Chat(session, view) if session == &open.owner => Some(view),
            _ => None,
        }) {
            view.update(cx, |chat, cx| {
                chat.set_plugin_display(&open.resource, Mode::Inline, window, cx)
            });
        }
    }

    pub(in crate::desk) fn finish_plugin_close(
        &mut self,
        id: &str,
        ok: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(chat) = self.browser_tabs.apps.returning.remove(id) else {
            return;
        };
        if ok {
            self.defer_reveal_plugin(chat, w, cx);
        } else {
            self.views.remove(id);
            self.show(false, w, cx);
        }
    }

    pub(in crate::desk) fn sync_plugin_apps(
        &mut self,
        visible: &[Pane],
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        for pane in visible.iter().filter(|p| p.provider_id == "plugin-app") {
            if self.browser_client(pane).is_none() {
                continue;
            }
            let owner = self.state.plugin_owners.get(&pane.id).map(String::as_str);
            let chat = owner_chat(self.nav.panes_for(&pane.workspace_id), owner).cloned();
            if let Some(chat) = chat
                && self.needs_view(&chat.id)
                && !self.browser_tabs.apps.returning.contains_key(&pane.id)
                && let Some(view) = self.make_pane(&chat, w, cx)
            {
                view.set_visible(false, cx);
                self.views.insert(chat.id, view);
            }
        }
        let apps = &self.browser_tabs.apps;
        let mut by_workspace = HashMap::<_, Vec<_>>::new();
        for pane in &self.nav.panes {
            if pane.provider_id == "plugin-app"
                && !apps.returning.contains_key(&pane.id)
                && let Some(resource) = resource_for(pane, &self.machine.id)
                && let Some(client) =
                    client_for(&self.client, &self.machine.id, &self.routes, &resource)
            {
                let owner = self
                    .state
                    .plugin_owners
                    .get(&pane.id)
                    .or_else(|| apps.opening.get(&pane.id).map(|o| &o.owner));
                by_workspace.entry(&pane.workspace_id).or_default().push((
                    owner,
                    &pane.id,
                    client.connection_id(),
                    resource,
                ));
            }
        }
        for (key, content) in &self.views {
            let Content::Chat(session, view) = content else {
                continue;
            };
            let Some(chat) = self.nav.pane(key) else {
                continue;
            };
            let resources = by_workspace
                .get(&chat.workspace_id)
                .into_iter()
                .flatten()
                .filter(|(owner, ..)| owner.is_none_or(|owner| owner == session))
                .map(|(_, id, connection, resource)| PluginTab {
                    resource: resource.clone(),
                    pane: (*id).clone(),
                    connection: *connection,
                    placement: placement::position(
                        self.state.layouts.get(&chat.workspace_id),
                        key,
                        id,
                    ),
                })
                .collect();
            view.update(cx, |chat, cx| chat.set_plugin_tabs(resources, w, cx));
        }
    }

    pub(super) fn plugin_route(
        &mut self,
        id: &str,
        route: &BrowserRoute,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(pane) = self.nav.pane(id) else {
            return false;
        };
        let Some(resource) = resource_for(pane, &self.machine.id) else {
            return false;
        };
        if !self.visible
            || self.modal_open()
            || self.browser_tabs.apps.returning.contains_key(id)
            || self
                .workspace()
                .is_none_or(|ws| ws.is_archived || ws.id != pane.workspace_id)
            || !self
                .layout()
                .and_then(|layout| layout.active())
                .is_some_and(|tree| tree.contains(id))
            || self.browser_client(pane).is_none()
        {
            return false;
        }
        let owner = self.state.plugin_owners.get(id);
        let mut matches = self.views.iter().filter_map(|(key, content)| {
            let Content::Chat(session, view) = content else {
                return None;
            };
            let chat = self.nav.pane(key)?;
            (chat.workspace_id == pane.workspace_id
                && chat.session_id() == Some(session)
                && owner.is_none_or(|o| o == session)
                && view.read(cx).owns_plugin_pane(&resource, id, cx))
            .then_some((key.clone(), view.clone()))
        });
        let Some((source, view)) = matches.next() else {
            return false;
        };
        if matches.next().is_some() {
            return false;
        }
        match route {
            BrowserRoute::PluginMessage { view_id, text } if view_id == &resource.view_id => {
                view.update(cx, |chat, cx| {
                    chat.send_plugin_message(&resource, text.clone(), w, cx)
                });
            }
            BrowserRoute::PluginDisplay { view_id, mode } if view_id == &resource.view_id => {
                if *mode == Mode::Fullscreen {
                    return true;
                }
                if !view.update(cx, |chat, cx| {
                    chat.set_plugin_display(&resource, *mode, w, cx)
                }) {
                    return false;
                }
                self.browser_tabs.apps.returning.insert(id.into(), source);
                self.sync_plugin_apps(&[], w, cx);
                self.close_browser(id, w, cx);
            }
            _ => return false,
        }
        true
    }
}

#[cfg(test)]
mod tests;
