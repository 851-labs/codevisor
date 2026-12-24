mod window;
mod workspace;

use super::Desk;
use desktop_control::{
    Capabilities, ClientContext, Command, PageContext, PageRequest, WindowRequest,
};
use desktop_settings::SettingsTab;
use gpui::{Context, Task, Window};
use std::time::{Duration, Instant};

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

impl Desk {
    pub(super) fn control(&self, w: &mut Window, cx: &mut Context<Self>) -> Option<Task<()>> {
        if !self.control_selected() {
            return None;
        }
        let mut connection = self
            .profile
            .read(cx)
            .window_identity
            .start(self.client.clone(), None)?;
        let control = window::Control::new(w, cx);
        Some(cx.spawn_in(w, async move |weak, cx| {
            while let Some(request) = connection.requests.recv().await {
                if request.reply.is_closed() {
                    continue;
                }
                let settings = match &request.command {
                    Command::Page(PageRequest::Settings { section }) => {
                        Some(Some(section.clone().unwrap_or_else(|| "general".into())))
                    }
                    Command::Page(PageRequest::Dismiss) => Some(None),
                    _ => None,
                };
                let transition = match &request.command {
                    Command::Window(action) => Some(*action),
                    _ => None,
                };
                let result = cx.update(|w, cx| {
                    let status = weak.update(cx, |desk, cx| {
                        desk.dispatch(request.command, &control, w, cx)
                    });
                    if matches!(status, Ok(Ok(())))
                        && matches!(transition, Some(WindowRequest::Frame { .. }))
                    {
                        w.bounds_changed(cx);
                    }
                    status
                });
                let Ok(Ok(status)) = result else { break };
                if let Err(error) = status {
                    let _ = request.reply.send(Err(error.into()));
                    continue;
                }
                let start = Instant::now();
                while !request.reply.is_closed() {
                    let result = cx.update(|w, cx| {
                        weak.update(cx, |desk, cx| {
                            if let Err(error) = desk.control_ready() {
                                return Some(Err(error.to_owned()));
                            }
                            if let Some(expected) = &settings
                                && desk.current_settings(cx) != *expected
                            {
                                return None;
                            }
                            transition
                                .is_none_or(|action| control.complete(action, w))
                                .then(|| Ok(desk.snapshot(&control, w, cx)))
                        })
                    });
                    let Ok(Ok(context)) = result else { return };
                    if let Some(context) = context {
                        let _ = request.reply.send(context);
                        break;
                    }
                    if start.elapsed() >= Duration::from_secs(8) {
                        let _ = request.reply.send(Err(
                            "Window did not finish the transition. Read context before retrying."
                                .into(),
                        ));
                        break;
                    }
                    cx.background_executor()
                        .timer(Duration::from_millis(25))
                        .await;
                }
            }
        }))
    }

    fn control_selected(&self) -> bool {
        self.visible
            && (!self.client.is_relayed() || self.routes.approved(&self.machine.id, &self.client))
    }

    fn control_ready(&self) -> Result<(), &'static str> {
        if !self.control_selected() {
            return Err("This machine is no longer selected or trusted");
        }
        if self.loading || self.offline.is_some() {
            return Err("Waiting for this machine");
        }
        Ok(())
    }

    fn dispatch(
        &mut self,
        command: Command,
        control: &window::Control,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        self.control_ready()?;
        let blocked = self.account_visible || crate::confirm::active(cx) || w.has_active_prompt();
        let dismiss = matches!(command, Command::Page(PageRequest::Dismiss))
            && self.settings_pane().is_some();
        if (blocked || self.overlay.is_some() && !dismiss)
            && !matches!(
                command,
                Command::Context | Command::Window(WindowRequest::Focus)
            )
        {
            return Err("Dismiss the current dialog first");
        }
        match command {
            Command::Context => {}
            Command::Navigate(request) => self.navigate_client(request, w, cx)?,
            Command::Page(PageRequest::Home | PageRequest::NewChat { project_id: None }) => {
                self.perform(super::commands::Command::NewChat, w, cx)
            }
            Command::Page(PageRequest::NewChat {
                project_id: Some(project_id),
            }) => {
                self.new_project_chat(&project_id, w, cx)?;
            }
            Command::Page(PageRequest::Dismiss) => {
                if dismiss && let Some(view) = self.settings_pane() {
                    if view.read(cx).busy() {
                        return Err("Dismiss the current dialog first");
                    }
                    view.update(cx, |pane, cx| pane.dismiss(cx));
                }
            }
            Command::Page(PageRequest::Settings { section }) => {
                let name = section.as_deref().unwrap_or("general");
                let (tab, _) = self
                    .settings_sections(cx)
                    .find(|(_, id)| *id == name)
                    .ok_or("Settings section is unsupported on this client")?;
                if self
                    .settings_pane()
                    .is_some_and(|view| view.read(cx).busy())
                {
                    return Err("Dismiss the current dialog first");
                }
                self.setup_settings(tab, false, w, cx);
            }
            Command::Layout(request) => self.change_layout(request, w, cx)?,
            Command::Window(request) => control.perform(request, self, w, cx)?,
        }
        Ok(())
    }

    fn current_settings(&self, cx: &gpui::App) -> Option<String> {
        let tab = self.settings_pane()?.read(cx).current_tab();
        SECTIONS
            .iter()
            .find(|(key, _)| *key == tab)
            .map(|(_, id)| (*id).to_owned())
    }

    fn settings_sections(
        &self,
        cx: &gpui::App,
    ) -> impl Iterator<Item = (SettingsTab, &'static str)> + use<> {
        let voice = self.features.read(cx).voice();
        SECTIONS
            .iter()
            .copied()
            .filter(move |(tab, _)| voice || *tab != SettingsTab::Voice)
    }

    fn snapshot(&self, control: &window::Control, w: &Window, cx: &Context<Self>) -> ClientContext {
        let workspaces = self.control_workspaces();
        let workspace_id = self
            .state
            .selected
            .clone()
            .filter(|id| workspaces.iter().any(|ws| &ws.id == id));
        let page = match (&workspace_id, self.bots.is_some()) {
            _ if self.archived() => "archived_workspace",
            (Some(_), true) => "bot",
            (Some(_), false) => "workspace",
            (None, _) => "new_chat",
        };
        let settings_section = self.current_settings(cx);
        ClientContext {
            window: control.context(
                w,
                self.panels
                    .visible(super::panels::Side::Sidebar, &self.state),
            ),
            page: Some(PageContext {
                page: page.into(),
                presentation: settings_section.is_some().then(|| "settings".into()),
                settings_section,
            }),
            is_active: w.is_window_active(),
            workspace_id,
            workspaces,
            capabilities: Some(Capabilities {
                layout_actions: workspace::layout_actions(false),
                settings_sections: self
                    .settings_sections(cx)
                    .map(|(_, id)| id.into())
                    .collect(),
                pages: ["home", "new_chat", "settings", "dismiss"]
                    .map(String::from)
                    .into(),
                window_actions: control.actions(),
            }),
        }
    }
}
