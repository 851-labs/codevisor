use super::Desk;
use desktop_control::{
    Capabilities, ClientContext, Command, DestinationKind, PageRequest, PaneContext, TabContext,
    WindowRequest, WorkspaceContext,
};
use gpui::{Context, Task, Window};
impl Desk {
    pub(super) fn control(
        client: desktop_core::Client,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Task<()>> {
        let mut connection = desktop_control::start(client)?;
        Some(cx.spawn_in(w, async move |weak, cx| {
            while let Some(request) = connection.requests.recv().await {
                let result = cx.update(|w, cx| {
                    weak.update(cx, |desk, cx| {
                        if request.reply.is_closed() {
                            return;
                        }
                        let result = desk
                            .dispatch(request.command, w, cx)
                            .map(|_| desk.snapshot(w))
                            .map_err(str::to_owned);
                        let _ = request.reply.send(result);
                    })
                });
                if !matches!(result, Ok(Ok(()))) {
                    break;
                }
            }
        }))
    }

    fn dispatch(
        &mut self,
        command: Command,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        if self.loading || self.offline.is_some() {
            return Err("Waiting for this machine");
        }
        if self.overlay.is_some()
            && !matches!(
                command,
                Command::Context | Command::Page(PageRequest::Dismiss)
            )
        {
            return Err("Dismiss the current dialog first");
        }
        match command {
            Command::Context => {}
            Command::Navigate(request) => {
                let workspace = self
                    .nav
                    .workspace(&request.workspace_id)
                    .filter(|ws| !ws.is_archived)
                    .ok_or("Workspace unavailable")?;
                if let Some(target) = request.destination {
                    let pane = match target.kind {
                        DestinationKind::Chat => self.nav.pane_for_session(&target.id),
                        DestinationKind::Tab => self
                            .state
                            .layouts
                            .get(&workspace.id)
                            .and_then(|layout| {
                                layout.tabs.iter().find(|tree| tree.first() == target.id)
                            })
                            .and_then(|tree| self.nav.pane(tree.first())),
                        DestinationKind::Pane | DestinationKind::Leaf => self.nav.pane(&target.id),
                    }
                    .filter(|p| p.workspace_id == workspace.id)
                    .ok_or("Pane unavailable")?
                    .id
                    .clone();
                    self.select_pane(&pane, w, cx);
                } else {
                    self.pick_workspace(&request.workspace_id, w, cx);
                }
            }
            Command::Page(PageRequest::Home | PageRequest::NewChat { project_id: None }) => {
                self.perform(super::commands::Command::NewChat, w, cx)
            }
            Command::Page(PageRequest::Dismiss) => self.dismiss(w, cx),
            Command::Page(PageRequest::Settings { section: None }) => self.settings(w, cx),
            Command::Window(WindowRequest::Sidebar { visible }) => {
                self.state.sidebar = visible;
                self.save(cx);
                cx.notify();
            }
            Command::Window(WindowRequest::Focus) => w.activate_window(),
            Command::Window(WindowRequest::Minimize) => w.minimize_window(),
            Command::Window(WindowRequest::Fullscreen { enabled }) => {
                if enabled != w.is_fullscreen() {
                    w.toggle_fullscreen();
                }
            }
            _ => return Err("This action is unavailable in this client"),
        }
        Ok(())
    }

    fn snapshot(&self, w: &Window) -> ClientContext {
        let workspaces = self
            .nav
            .workspaces
            .iter()
            .filter(|ws| !ws.is_archived)
            .filter_map(|ws| {
                let layout = self.state.layouts.get(&ws.id)?;
                let active = layout.active()?;
                let tabs = layout
                    .tabs
                    .iter()
                    .map(|tree| {
                        let mut ids = Vec::new();
                        tree.leaves(&mut ids);
                        let panes = ids
                            .into_iter()
                            .filter_map(|id| self.nav.pane(id))
                            .map(|p| PaneContext {
                                id: p.id.clone(),
                                kind: p.pane_type.clone(),
                                title: p.display_title().to_owned(),
                                session_id: p.session_id().map(str::to_owned),
                                leaf_id: Some(p.id.clone()),
                            })
                            .collect();
                        let focus = if tree.contains(&layout.focus) {
                            layout.focus.clone()
                        } else {
                            tree.first().into()
                        };
                        TabContext {
                            id: tree.first().into(),
                            panes,
                            active_leaf_id: Some(focus),
                            splits: None,
                        }
                    })
                    .collect();
                Some(WorkspaceContext {
                    id: ws.id.clone(),
                    project_id: ws.project_id.clone(),
                    name: ws.name.clone(),
                    tab_id: active.first().into(),
                    pane_id: Some(layout.focus.clone()),
                    session_id: self
                        .nav
                        .pane(&layout.focus)
                        .and_then(|p| p.session_id())
                        .map(str::to_owned),
                    tabs,
                    layout_actions: None,
                })
            })
            .collect::<Vec<_>>();
        let workspace_id = self
            .state
            .selected
            .clone()
            .filter(|id| workspaces.iter().any(|ws| &ws.id == id));
        ClientContext {
            is_active: w.is_window_active(),
            workspace_id,
            workspaces,
            capabilities: Some(Capabilities {
                pages: ["home", "new_chat", "settings", "dismiss"]
                    .map(String::from)
                    .into(),
                window_actions: ["focus", "minimize", "fullscreen", "sidebar"]
                    .map(String::from)
                    .into(),
                ..Default::default()
            }),
            ..Default::default()
        }
    }
}
