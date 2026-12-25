use super::*;
use crate::{
    RemoteDestination,
    machine::date,
    sandbox::{Lifecycle, Log, Sandbox, State, stage_name},
};
use chrono::Utc;
use std::sync::Arc;

impl View<'_, '_> {
    pub(super) fn sandbox_details(&self, id: &str, expanded: bool, log: Option<&Log>) -> Div {
        let data = &self.pane.data;
        let Some(s) = data.sandbox(id) else {
            return self.note("This sandbox is no longer available.");
        };
        let mut rows = vec![
            row().justify_between().child("Status").child(self.badge(
                s.status(),
                s.active(),
                s.transitioning(),
            )),
            self.line(
                "Provider",
                data.catalog
                    .vendor(&s.provider)
                    .map(|v| &v.display_name)
                    .unwrap_or(&s.provider)
                    .clone(),
            ),
        ];
        if let Some(name) = &s.profile_name {
            rows.push(self.line("Profile", name.clone()));
        }
        if s.runner.is_some() {
            rows.push(self.line("Runtime", "Standalone runner"));
        }
        if let Some(platform) = &s.platform {
            let os = match platform.as_str() {
                "win32" => "Windows",
                "darwin" => "macOS",
                "linux" => "Linux",
                other => other,
            };
            rows.push(self.line("System", os.to_owned()));
        }
        rows.push(self.line(
            "Project",
            s.project_name.as_ref().unwrap_or(&s.project_id).clone(),
        ));
        if let Some(name) = &s.workspace_name {
            rows.push(self.line("Workspace", name.clone()));
        }
        rows.push(self.line("Created", date(&s.created_at)));
        if let Some(last) = &s.last_active_at {
            rows.push(self.line("Last active", date(last)));
        }
        if let Some(expires) = &s.expires_at {
            rows.push(self.line("Expires", date(expires)));
        }
        if let Some(archived) = &s.archived_at {
            rows.push(self.line("Archived", date(archived)));
        }
        if let Some(error) = &s.error {
            rows.push(self.warning(safe_line(error)));
        }
        if let Some(progress) = &s.clone_progress
            && s.state == State::Cloning
        {
            rows.push(self.note(safe_line(progress)));
        }
        if s.restores_workspace && s.setting_up() {
            rows.push(self.note("Restoring the saved workspace on this machine."));
        }
        if s.has_saved_work || s.has_saved_chats {
            let saved = match (s.has_saved_work, s.has_saved_chats) {
                (true, true) => "Work and chats",
                (true, false) => "Work",
                _ => "Chats",
            };
            rows.push(self.line("Saved", saved));
        }
        for (loss, label) in [(&s.work_lost, "Work"), (&s.chats_lost, "Chats")] {
            if let Some(reason) = loss {
                rows.push(self.warning(format!(
                    "{label} couldn’t be recovered. {}",
                    safe_line(reason)
                )));
            }
        }
        if s.destroy_waits_for_device && s.state == State::Destroying {
            rows.push(self.note("Keep a signed-in device online to finish saving this workspace."));
        }
        if s.state == State::Archived && s.kept_in_cloud && !s.cloud_recovery {
            rows.push(self.note(
                "Restore this archived workspace on a signed-in device that has its recovery key.",
            ));
        } else if s.actions().contains(&Lifecycle::Restore)
            && s.restore_profile(&data.catalog.profiles).is_none()
        {
            rows.push(self.note("The restore profile is unavailable or has changed. Refresh Sandboxes and check the profile and provider."));
        }
        let mut body = self
            .stack()
            .child(self.section("Sandbox", rows).child(self.sandbox_actions(s)));
        let now = Utc::now();
        let stages: Vec<_> = s
            .stages()
            .into_iter()
            .filter_map(|(stage, step)| {
                let name = stage_name(stage).to_owned();
                let (status, complete, busy) = match step {
                    Some(step) if step.ended_at.is_some() => (
                        step.elapsed(now).map_or_else(
                            || "Complete".into(),
                            |elapsed| format!("Complete · {elapsed}"),
                        ),
                        true,
                        false,
                    ),
                    Some(_) if s.state == State::Failed => ("Failed".into(), false, false),
                    Some(step) if s.setting_up() => (
                        step.elapsed(now).unwrap_or_else(|| "In progress".into()),
                        false,
                        true,
                    ),
                    None if s.setting_up() => ("Pending".into(), false, false),
                    _ => return None,
                };
                Some(
                    row()
                        .gap(px(8.))
                        .child(div().flex_1().child(name))
                        .child(self.badge(status, complete, busy)),
                )
            })
            .collect();
        if !stages.is_empty() {
            body = body.child(self.section("Setup", stages));
        }
        body.child(self.log(expanded, log))
    }

    fn sandbox_actions(&self, sandbox: &Sandbox) -> Div {
        let mut row = self.actions();
        let target = Arc::new(sandbox.clone());
        for action in sandbox.actions() {
            let Some(handler) = self.pane.sandbox_action(target.clone(), action) else {
                continue;
            };
            let button = self.button(
                format!("action-{}", action.verb()),
                format!("{}…", action.verb()),
                handler,
            );
            row = row.child(if action == Lifecycle::Destroy {
                button.danger()
            } else {
                button
            });
        }
        if !sandbox.active() {
            return row;
        }
        if sandbox.runner.is_some() {
            return match self.runner_button(sandbox) {
                Some(button) => row.child(button.primary()),
                None => row.child(self.note(
                    "The sandbox runner isn’t available. Refresh Machines to check its connection.",
                )),
            };
        }
        let data = &self.pane.data;
        if let Some(info) = &data.info
            && sandbox.machine_id.as_ref() == Some(&info.id)
            && sandbox
                .device_id
                .as_ref()
                .is_none_or(|d| Some(d) == info.cloud_device_id.as_ref())
            && data.current().is_some_and(|m| !self.pane.changed_key(m))
        {
            let id = info.id.clone();
            row = row.child(self.button("open-desktop", "Open Desktop", move |_, cx| {
                cx.emit(MachineEvent::Desktop(id.clone()))
            }));
            if let Some(id) = sandbox.workspace_id.clone() {
                row = row.child(
                    self.button("open-workspace", "Open Workspace", move |_, cx| {
                        cx.emit(MachineEvent::OpenWorkspace(id.clone()))
                    })
                    .primary(),
                );
            }
            return row;
        }
        let Some(access) = self.pane.remote.as_ref().filter(|_| data.cloud_connected()) else {
            return row.child(self.note("Connect to this sandbox’s machine to open it."));
        };
        if let Some(device_id) = &sandbox.device_id
            && access.changed_keys.contains(device_id)
        {
            let device_id = device_id.clone();
            return row.child(self.button(
                "review-sandbox-key",
                "Review Changed Key…",
                move |_, cx| {
                    cx.emit(crate::MachineRequest::ReviewKey {
                        device_id: device_id.clone(),
                    });
                },
            ));
        }
        if sandbox.device_id.is_none() && sandbox.machine_id.is_none() {
            return row.child(self.note("Waiting for the sandbox machine to connect…"));
        }
        let id = sandbox.id.clone();
        row = row.child(
            self.button("open-desktop", "Open Desktop", move |pane, cx| {
                pane.open_sandbox_remote(
                    &id,
                    RemoteDestination::SandboxDesktop {
                        sandbox_id: id.clone(),
                    },
                    cx,
                );
            }),
        );
        if let Some(destination) = sandbox.project_destination() {
            let label = if sandbox.workspace_id.is_some() {
                "Open Workspace"
            } else {
                "Open Project"
            };
            let id = sandbox.id.clone();
            row = row.child(
                self.button("open-project", label, move |pane, cx| {
                    pane.open_sandbox_remote(&id, destination.clone(), cx)
                })
                .primary(),
            );
        }
        row
    }

    pub(super) fn runner_button(&self, sandbox: &Sandbox) -> Option<ActionButton> {
        let data = &self.pane.data;
        let access = self.pane.remote.as_ref()?;
        let destination = sandbox.project_destination()?;
        let device = sandbox.verified_device(data.info.as_ref()?, &data.presence)?;
        if !data.runner_access() || access.local_device_id.as_ref() == Some(&device.device_id) {
            return None;
        }
        let id = sandbox.id.clone();
        if access.changed_keys.contains(&device.device_id) {
            let device_id = device.device_id.clone();
            return Some(self.button(
                format!("review-runner-{id}"),
                "Review Changed Key…",
                move |_, cx| {
                    cx.emit(crate::MachineRequest::ReviewKey {
                        device_id: device_id.clone(),
                    })
                },
            ));
        }
        let label = match &destination {
            RemoteDestination::Workspace { .. } => "Open Workspace",
            _ => "Open Project",
        };
        Some(
            self.button(format!("open-runner-{id}"), label, move |pane, cx| {
                pane.open_sandbox_remote(&id, destination.clone(), cx)
            })
            .accessibility_label(format!("{label} on {}", sandbox.name)),
        )
    }

    fn log(&self, expanded: bool, log: Option<&Log>) -> Div {
        let symbol = if expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        };
        let section = self.group().child(
            row().child(
                self.button("toggle-log", "Setup Log", MachinesPane::toggle_log)
                    .accessibility_label(if expanded {
                        "Hide setup log"
                    } else {
                        "Show setup log"
                    })
                    .icon(symbol)
                    .ghost(),
            ),
        );
        if !expanded {
            return section;
        }
        let Some(log) = log else {
            return section.child(if self.pane.read.is_some() {
                self.loading()
            } else {
                self.note("Setup log unavailable.")
            });
        };
        if log.lines.is_empty() {
            return section.child(self.note("No setup output yet."));
        }
        let mut output = column()
            .font_family(self.cx.theme().mono_font_family.clone())
            .gap(px(3.))
            .w_full()
            .p(px(10.))
            .rounded(px(8.))
            .bg(self.cx.theme().colors.list);
        for line in &log.lines {
            let text = format!(
                "{}  {}",
                safe_line(stage_name(&line.stage)),
                safe_line(&line.line)
            );
            output = output.child(self.note(text).when(line.stream == "stderr", |label| {
                label.text_color(self.cx.theme().danger)
            }));
        }
        section.child(output)
    }
}
