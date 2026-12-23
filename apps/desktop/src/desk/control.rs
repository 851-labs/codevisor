use super::Desk;
use desktop_control::{
    Capabilities, ClientContext, Command, DestinationKind, LayoutAction, LayoutRequest,
    PageContext, PageRequest, PaneContext, TabContext, WindowContext, WindowRequest,
    WorkspaceContext,
};
use desktop_settings::SettingsTab;
use gpui::{Context, Task, Window};

const SECTIONS: &[(SettingsTab, &str)] = &[
    (SettingsTab::Account, "account"),
    (SettingsTab::Machines, "machines"),
    (SettingsTab::Projects, "projects"),
    (SettingsTab::Sandboxes, "sandboxes"),
    (SettingsTab::General, "general"),
    (SettingsTab::Updates, "updates"),
    (SettingsTab::Notifications, "notifications"),
    (SettingsTab::Shortcuts, "shortcuts"),
    (SettingsTab::Harnesses, "agents"),
    (SettingsTab::Plugins, "plugins"),
    (SettingsTab::Skills, "skills"),
    (SettingsTab::Voice, "voice"),
    (SettingsTab::Developer, "developer"),
];

fn layout_actions(bot: bool) -> Vec<String> {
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
    names.iter().map(|name| (*name).into()).collect()
}

impl Desk {
    pub(super) fn control(&self, w: &mut Window, cx: &mut Context<Self>) -> Option<Task<()>> {
        let mut connection = self
            .profile
            .read(cx)
            .window_identity
            .start(self.client.clone(), None)?;
        #[cfg(debug_assertions)]
        eprintln!("Rust control window {}", connection.client_id);
        self.client.set_window_id(&connection.client_id);
        Some(cx.spawn_in(w, async move |weak, cx| {
            while let Some(request) = connection.requests.recv().await {
                let result = cx.update(|w, cx| {
                    weak.update(cx, |desk, cx| {
                        if request.reply.is_closed() {
                            return;
                        }
                        let result = desk
                            .dispatch(request.command, w, cx)
                            .map(|_| desk.snapshot(w, cx))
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
        if (self.modal_open() || crate::confirm::active(cx))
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
                        DestinationKind::Tab => {
                            self.state.layouts.get(&workspace.id).and_then(|layout| {
                                self.nav.pane(layout.tab_focus(layout.tab(&target.id)?))
                            })
                        }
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
            Command::Page(PageRequest::NewChat {
                project_id: Some(project_id),
            }) => {
                let project = self
                    .nav
                    .project(&project_id)
                    .filter(|p| !p.is_bot)
                    .ok_or("Project is unavailable on this machine")?;
                let selection = desktop_projects::Selection {
                    id: project.id.clone(),
                    name: project.name.clone(),
                    new_worktree: self
                        .profile
                        .read(cx)
                        .preferences
                        .project_choices
                        .saved_worktree(
                            &self.machine.id,
                            &project.id,
                            project.default_run_location.as_deref(),
                        ),
                };
                self.perform(super::commands::Command::NewChat, w, cx);
                self.home
                    .update(cx, |home, cx| home.select_project(Some(selection), cx));
            }
            Command::Page(PageRequest::Dismiss) => self.dismiss(w, cx),
            Command::Page(PageRequest::Settings { section }) => {
                let name = section.as_deref().unwrap_or("general");
                let (tab, _) = self
                    .settings_sections()
                    .find(|(_, id)| *id == name)
                    .ok_or("Settings section is unsupported on this client")?;
                self.settings(w, cx);
                if let Some(view) = &self.settings_view {
                    view.update(cx, |pane, cx| pane.show(tab, cx));
                }
            }
            Command::Layout(request) => self.change_layout(request, w, cx)?,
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

    fn settings_sections(&self) -> impl Iterator<Item = (SettingsTab, &'static str)> + use<> {
        #[cfg(feature = "voice")]
        let voice = self.voice_enabled;
        #[cfg(not(feature = "voice"))]
        let voice = false;
        SECTIONS
            .iter()
            .copied()
            .filter(move |(tab, _)| voice || *tab != SettingsTab::Voice)
    }

    fn change_layout(
        &mut self,
        request: LayoutRequest,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        let workspace = self
            .nav
            .workspace(&request.workspace_id)
            .filter(|ws| !ws.is_archived)
            .ok_or("Workspace is unavailable")?;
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
            self.state.new_tabs.push(added);
            self.reconcile();
        }
        self.show(focus, w, cx);
        self.save(cx);
        Ok(())
    }

    fn snapshot(&self, w: &Window, cx: &Context<Self>) -> ClientContext {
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
                                kind: match p.pane_type.as_str() {
                                    "new-tab" => "newTab",
                                    "screen-sharing" => "screenSharing",
                                    "file" => "document",
                                    _ if p.provider_id.starts_with("plugin:") => "plugin",
                                    other => other,
                                }
                                .into(),
                                title: self.pane_title(p).to_owned(),
                                session_id: p.session_id().map(str::to_owned),
                                leaf_id: Some(p.id.clone()),
                            })
                            .collect();
                        TabContext {
                            id: layout.tab_id(tree).into(),
                            panes,
                            active_leaf_id: Some(layout.tab_focus(tree).into()),
                            splits: Some(tree.splits()),
                        }
                    })
                    .collect();
                Some(WorkspaceContext {
                    id: ws.id.clone(),
                    project_id: ws.project_id.clone(),
                    name: ws.name.clone(),
                    tab_id: layout.tab_id(active).into(),
                    pane_id: Some(layout.focus.clone()),
                    session_id: self
                        .nav
                        .pane(&layout.focus)
                        .and_then(|p| p.session_id())
                        .map(str::to_owned),
                    tabs,
                    layout_actions: Some(layout_actions(
                        self.nav.project(&ws.project_id).is_some_and(|p| p.is_bot),
                    )),
                })
            })
            .collect::<Vec<_>>();
        let workspace_id = self
            .state
            .selected
            .clone()
            .filter(|id| workspaces.iter().any(|ws| &ws.id == id));
        let bounds = w.window_bounds().get_bounds();
        let page = match (&workspace_id, self.bots.is_some()) {
            (Some(_), true) => "bot",
            (Some(_), false) => "workspace",
            (None, _) => "new_chat",
        };
        let settings_section = self.settings_view.as_ref().and_then(|view| {
            let tab = view.read(cx).current_tab();
            SECTIONS
                .iter()
                .find(|(key, _)| *key == tab)
                .map(|(_, id)| (*id).to_owned())
        });
        ClientContext {
            window: Some(WindowContext {
                x: f32::from(bounds.origin.x).into(),
                y: f32::from(bounds.origin.y).into(),
                width: f32::from(bounds.size.width).into(),
                height: f32::from(bounds.size.height).into(),
                is_fullscreen: w.is_fullscreen(),
                is_minimized: !w.is_visible(),
                sidebar_visible: self.state.sidebar,
            }),
            page: Some(PageContext {
                page: page.into(),
                presentation: settings_section.as_ref().map(|_| "settings".into()),
                settings_section,
            }),
            is_active: w.is_window_active(),
            workspace_id,
            workspaces,
            capabilities: Some(Capabilities {
                layout_actions: layout_actions(false),
                settings_sections: self.settings_sections().map(|(_, id)| id.into()).collect(),
                pages: ["home", "new_chat", "settings", "dismiss"]
                    .map(String::from)
                    .into(),
                window_actions: ["focus", "minimize", "fullscreen", "sidebar"]
                    .map(String::from)
                    .into(),
            }),
        }
    }
}
