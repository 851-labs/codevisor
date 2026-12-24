use super::Desk;
use crate::layout::{Layout, LocalTab, Tree};
use desktop_control::{
    Destination, DestinationKind, LayoutAction, LayoutRequest, NavigationRequest, PaneContext,
    TabContext, WorkspaceContext,
};
use desktop_core::navigation::{Navigation, Pane, Workspace};
use gpui::{Context, Window};

pub(super) fn layout_actions(bot: bool) -> Vec<String> {
    let names: &[&str] = if bot {
        &["split", "move", "resize"]
    } else {
        &[
            "new_tab",
            "reorder_tabs",
            "split",
            "move",
            "detach",
            "resize",
        ]
    };
    names.iter().copied().map(String::from).collect()
}

impl Desk {
    pub(super) fn navigate_client(
        &mut self,
        request: NavigationRequest,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        let workspace = self
            .nav
            .workspace(&request.workspace_id)
            .filter(|ws| available(ws, &self.machine.id))
            .ok_or("Workspace unavailable")?;
        if let Some(target) = request.destination {
            let pane = self
                .control_view(workspace)
                .and_then(|view| view.destination(&target))
                .ok_or("Pane unavailable")?;
            self.select_pane(&pane, w, cx);
        } else {
            let id = workspace.id.clone();
            self.pick_workspace(&id, w, cx);
        }
        Ok(())
    }

    pub(super) fn change_layout(
        &mut self,
        request: LayoutRequest,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        let workspace = self
            .nav
            .workspace(&request.workspace_id)
            .filter(|ws| available(ws, &self.machine.id))
            .ok_or("Workspace is unavailable")?;
        if self.bot_pages.layout(&workspace.id).is_some() {
            return Err("Return to the bot conversation to change splits");
        }
        if self
            .nav
            .project(&workspace.project_id)
            .is_some_and(|p| p.is_bot)
            && matches!(
                request.action,
                LayoutAction::NewTab
                    | LayoutAction::Detach { .. }
                    | LayoutAction::ReorderTabs { .. }
            )
        {
            return Err("Bot conversations support splits only");
        }
        let layout = self
            .state
            .layouts
            .get_mut(&workspace.id)
            .ok_or("Workspace layout is unavailable")?;
        let focus = request.focus && self.state.selected.as_ref() == Some(&workspace.id);
        if let Some(added) = layout.apply(&workspace.id, request.action, request.focus)? {
            self.state.local_tabs.push(added);
            self.reconcile(w, cx);
        }
        self.show(focus, w, cx);
        self.save(cx);
        Ok(())
    }

    pub(super) fn control_workspaces(&self) -> Vec<WorkspaceContext> {
        self.nav
            .workspaces
            .iter()
            .filter(|ws| available(ws, &self.machine.id))
            .filter_map(|ws| {
                let page = self.bot_pages.layout(&ws.id).is_some();
                let mut snapshot = self.control_view(ws)?.snapshot(|pane| {
                    if page || self.client.is_remote() {
                        self.nav.pane_title(pane).to_owned()
                    } else {
                        self.pane_title(pane).to_owned()
                    }
                })?;
                if page {
                    snapshot.layout_actions = Some(Vec::new());
                }
                Some(snapshot)
            })
            .collect()
    }

    fn control_view<'a>(&'a self, workspace: &'a Workspace) -> Option<WorkspaceView<'a>> {
        Some(WorkspaceView {
            nav: &self.nav,
            workspace,
            layout: self
                .bot_pages
                .layout(&workspace.id)
                .or_else(|| self.state.layouts.get(&workspace.id))?,
        })
    }
}

fn available(workspace: &Workspace, server: &str) -> bool {
    !workspace.is_archived && workspace.server_id == server
}

struct WorkspaceView<'a> {
    nav: &'a Navigation,
    workspace: &'a Workspace,
    layout: &'a Layout,
}

impl WorkspaceView<'_> {
    fn destination(&self, target: &Destination) -> Option<String> {
        let pane = match target.kind {
            DestinationKind::Chat => self.nav.panes_for(&self.workspace.id).find(|pane| {
                self.session_id(pane)
                    .is_some_and(|id| id.eq_ignore_ascii_case(&target.id))
            }),
            DestinationKind::Tab => {
                let tab = self
                    .layout
                    .tabs
                    .iter()
                    .find(|tree| self.layout.tab_id(tree).eq_ignore_ascii_case(&target.id))?;
                self.nav.pane(self.layout.tab_focus(tab))
            }
            DestinationKind::Pane | DestinationKind::Leaf => self.nav.pane(&target.id),
        }?;
        let present = pane.workspace_id == self.workspace.id
            && self.layout.tabs.iter().any(|tree| tree.contains(&pane.id));
        present.then(|| pane.id.clone())
    }

    fn snapshot(&self, title: impl Fn(&Pane) -> String) -> Option<WorkspaceContext> {
        let active = self.layout.active()?;
        let bot = self
            .nav
            .project(&self.workspace.project_id)
            .is_some_and(|p| p.is_bot);
        Some(WorkspaceContext {
            id: self.workspace.id.clone(),
            project_id: self.workspace.project_id.clone(),
            name: self.workspace.name.clone(),
            tab_id: self.layout.tab_id(active).into(),
            pane_id: Some(self.layout.focus.clone()),
            session_id: self
                .nav
                .pane(&self.layout.focus)
                .filter(|p| p.workspace_id == self.workspace.id)
                .and_then(|p| self.session_id(p))
                .map(str::to_owned),
            tabs: self
                .layout
                .tabs
                .iter()
                .map(|tree| self.tab(tree, &title))
                .collect(),
            layout_actions: Some(layout_actions(bot)),
        })
    }

    fn tab(&self, tree: &Tree, title: &impl Fn(&Pane) -> String) -> TabContext {
        let mut ids = Vec::new();
        tree.leaves(&mut ids);
        let panes = ids
            .into_iter()
            .filter_map(|id| self.nav.pane(id))
            .filter(|p| p.workspace_id == self.workspace.id)
            .map(|p| self.pane(p, title))
            .collect();
        TabContext {
            id: self.layout.tab_id(tree).into(),
            panes,
            active_leaf_id: Some(self.layout.tab_focus(tree).into()),
            splits: Some(tree.splits()),
        }
    }

    fn pane(&self, pane: &Pane, title: &impl Fn(&Pane) -> String) -> PaneContext {
        let kind = match pane.pane_type.as_str() {
            "new-tab" => "newTab",
            "screen-sharing" => "screenSharing",
            "file" => "document",
            _ if pane.provider_id.starts_with("plugin:") => "plugin",
            other => other,
        };
        PaneContext {
            id: pane.id.clone(),
            kind: kind.into(),
            title: if self.owns_resource(pane) {
                title(pane)
            } else if LocalTab::is_subagent(pane) {
                "Subagent".into()
            } else {
                pane.title.clone()
            },
            session_id: self.session_id(pane).map(str::to_owned),
            leaf_id: Some(pane.id.clone()),
        }
    }

    fn session_id<'a>(&self, pane: &'a Pane) -> Option<&'a str> {
        pane.session_id().filter(|_| self.owns_resource(pane))
    }

    fn owns_resource(&self, pane: &Pane) -> bool {
        pane.resource_server_id
            .as_ref()
            .is_none_or(|id| id == &self.workspace.server_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Direction;
    use serde_json::json;

    fn navigation() -> Navigation {
        let chat = |id: &str, workspace: &str, server: &str| {
            json!({
                "id":id, "workspaceId":workspace, "providerId":"codevisor", "paneType":"chat",
                "resourceKind":"session", "resourceId":"session", "resourceServerId":server,
                "title":"Stored title", "revision":1, "createdAt":""
            })
        };
        serde_json::from_value(json!({
            "eventCursor":1, "sessions":[], "checkouts":[],
            "projects":[{"id":"p","name":"Bot","locations":[],"isBot":true}],
            "workspaces":[{"id":"here","serverId":"owner","projectId":"p","name":"Workspace",
                           "handle":"here","isArchived":false,"createdAt":""}],
            "panes":[chat("other", "elsewhere", "owner"), chat("peer", "here", "guest"),
                     chat("local", "here", "owner")]
        }))
        .unwrap()
    }

    #[test]
    fn navigation_resolves_the_requested_workspace_and_only_its_own_chat_ids() {
        let nav = navigation();
        let mut layout = Layout::default();
        layout.reconcile(["local", "peer"]);
        layout.group("peer", "local", Direction::Left);
        let view = WorkspaceView {
            nav: &nav,
            workspace: &nav.workspaces[0],
            layout: &layout,
        };
        let target = |kind, id: &str| {
            view.destination(&Destination {
                kind,
                id: id.into(),
            })
        };
        assert_eq!(
            target(DestinationKind::Chat, "SESSION").as_deref(),
            Some("local")
        );
        assert_eq!(
            target(DestinationKind::Tab, "LOCAL").as_deref(),
            Some("peer")
        );
        assert_eq!(target(DestinationKind::Pane, "other"), None);
        assert_eq!(
            target(DestinationKind::Leaf, "local").as_deref(),
            Some("local")
        );
    }

    #[test]
    fn context_keeps_peer_leaves_in_the_split_without_attributing_their_chats_to_the_host() {
        let nav = navigation();
        let mut layout = Layout::default();
        layout.reconcile(["local", "peer"]);
        layout.group("peer", "local", Direction::Right);
        let view = WorkspaceView {
            nav: &nav,
            workspace: &nav.workspaces[0],
            layout: &layout,
        };
        let context = view.snapshot(|_| "Local title".into()).unwrap();
        let tab = &context.tabs[0];
        assert_eq!(context.session_id, None);
        assert_eq!(context.pane_id.as_deref(), Some("peer"));
        assert_eq!(tab.active_leaf_id, context.pane_id);
        assert_eq!(tab.panes[0].session_id.as_deref(), Some("session"));
        assert_eq!(tab.panes[1].session_id, None);
        assert_eq!(tab.panes[1].title, "Stored title");
        assert_eq!(tab.splits.as_ref().unwrap()[0].children[1], ["peer"]);
        assert_eq!(context.layout_actions.unwrap(), ["split", "move", "resize"]);
    }
}
