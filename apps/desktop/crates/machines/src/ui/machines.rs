use super::controls::{MenuItem, popup};
use super::*;
use crate::{
    RemoteDestination,
    machine::{Machine, date},
};
use chrono::Utc;
use std::rc::Rc;

impl View<'_, '_> {
    pub(super) fn key_review(&self, device_id: &str) -> Div {
        let warning = self.warning("This machine’s encryption key changed. Verify the key in Account before reconnecting. Work already sent to the machine may continue.")
            .id("server-key-changed")
            .role(gpui::Role::Alert);
        let mut actions =
            self.actions()
                .child(self.button("close-key-review", "Close", MachinesPane::back));
        if let Some(access) = &self.pane.remote
            && self
                .pane
                .data
                .info
                .as_ref()
                .and_then(|info| info.cloud_device_id.as_deref())
                == Some(device_id)
        {
            let changed = access.changed_keys.contains(device_id);
            let runner = self.pane.api.server.is_runner();
            let label = if changed {
                "Review Key…"
            } else if runner {
                "Back to Machines"
            } else {
                "Reconnect"
            };
            let device_id = device_id.to_owned();
            actions = actions.child(self.button("review-server-key", label, move |pane, cx| {
                if let Some(access) = &pane.remote {
                    if runner && !access.changed_keys.contains(&device_id) {
                        pane.home(cx);
                    } else {
                        cx.emit(access.request(&device_id, RemoteDestination::Machine));
                    }
                }
            }));
        }
        self.sheet("Key Changed", self.group().child(warning), actions)
    }

    pub(super) fn machines(&self) -> Div {
        let data = &self.pane.data;
        let mut rows: Vec<_> = data
            .machines
            .iter()
            .filter(|m| {
                m.ephemeral.is_none() && data.device(m).is_none_or(|d| d.ephemeral.is_none())
            })
            .map(|m| self.machine_row(m))
            .collect();
        let runners: Vec<_> = data
            .sandboxes
            .iter()
            .filter(|s| s.runner.is_some())
            .map(|s| self.runner_row(s))
            .collect();
        if rows.is_empty() && runners.is_empty() {
            rows.push(self.note("No machines connected"));
        }
        let mut body = self.stack();
        if !rows.is_empty() {
            body = body.child(self.section("Machines", rows)
                .child(self.note("To add a machine, install Codevisor on it and run codevisor auth login to sign in to your Codevisor Cloud account.")));
        }
        if !runners.is_empty() {
            body = body.child(self.section("Sandbox Runners", runners));
        }
        if self.pane.api.server.is_runner() {
            return body.when(self.pane.network.relay, |body| {
                body.child(self.section("", vec![self.network()]))
            });
        }
        let cloud = data
            .link
            .as_ref()
            .map_or("Unavailable", |link| link.status());
        let mut settings = vec![self.network()];
        let roles = data
            .roles
            .as_ref()
            .map(|roles| {
                let count = roles.roles.iter().filter(|r| r.held).count();
                format!("{count} held on this machine")
            })
            .unwrap_or_else(|| "Unavailable".into());
        settings.push(self.link(
            "roles",
            "Machine Roles",
            self.pair("Machine Roles", roles),
            |pane, cx| {
                pane.show(Page::Roles, cx);
                pane.refresh(cx);
            },
        ));
        settings.push(self.line("Codevisor Cloud", cloud.to_owned()));
        body.child(self.section("", settings))
    }

    pub(super) fn machine_menu(&self) -> AnyElement {
        let mut items = vec![self.item("Connect to Server…", |pane, cx| {
            pane.edit(Editor::direct(), cx)
        })];
        if self.pane.data.link.as_ref().is_some_and(|l| !l.connected) {
            items.push(self.item("Join with Invite…", |pane, cx| {
                pane.edit(Editor::join(), cx)
            }));
        } else if self.pane.data.link.is_some()
            && (self.pane.api.cloud.is_none() || self.pane.data.cloud_connected())
        {
            items.push(self.item("Add via SSH…", |pane, cx| pane.edit(Editor::ssh(), cx)));
            items.push(self.item("Create Invite…", |pane, cx| {
                pane.request(Operation::Invite, cx)
            }));
        }
        Button::new("add-machine")
            .ghost()
            .small()
            .icon(IconName::Plus)
            .accessibility_label("Add Machine")
            .tooltip("Add Machine")
            .disabled(self.pane.write.is_some())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| popup(menu, &items))
            .into_any_element()
    }

    fn actions_for(&self, machine: &Machine) -> Vec<MenuItem> {
        let data = &self.pane.data;
        let id = machine.id.clone();
        let mut items = vec![self.item("Details…", move |pane, cx| {
            pane.open_machine(id.clone(), cx)
        })];
        if self.pane.changed_key(machine) {
            let id = machine.id.clone();
            items.push(self.item("Review Changed Key…", move |pane, cx| {
                pane.review_key(&id, cx)
            }));
        } else if machine.online {
            if self.pane.remote_available(machine) {
                let id = machine.id.clone();
                items.push(self.item("Connect", move |pane, cx| {
                    pane.open_remote(&id, RemoteDestination::Machine, cx)
                }));
            }
            if self.desktop_available(machine) {
                let id = machine.id.clone();
                items.push(self.item("Open Desktop", move |pane, cx| {
                    pane.open_remote(&id, RemoteDestination::Desktop, cx)
                }));
            }
        }
        if data
            .device(machine)
            .is_some_and(|device| device.ephemeral.is_none())
        {
            let id = machine.id.clone();
            items.push(self.item("Edit…", move |pane, cx| pane.edit_machine(&id, cx)));
        }
        if self.pane.removal(&machine.id).is_some() {
            let id = machine.id.clone();
            items.push(
                self.item("Disconnect…", move |pane, cx| pane.disconnect(&id, cx))
                    .danger(),
            );
        }
        items
    }

    fn desktop_available(&self, machine: &Machine) -> bool {
        if !machine.is_current {
            return self.pane.remote_available(machine);
        }
        self.pane.data.info.as_ref().is_some_and(|info| {
            info.features
                .iter()
                .any(|feature| feature == "screen-sharing-v1")
        })
    }

    fn machine_row(&self, machine: &Machine) -> Div {
        let api = &self.pane.api;
        let data = &self.pane.data;
        let presence = data.device(machine);
        let name = presence.map(|d| &d.name).unwrap_or(&machine.name);
        let symbol = presence.and_then(|d| d.icon.as_deref()).or_else(|| {
            if machine.is_current {
                data.info.as_ref()?.icon.as_deref()
            } else {
                None
            }
        });
        let subtitle = if machine.is_current && !api.server.is_relayed() {
            api.server.base_url()
        } else {
            "Codevisor Cloud"
        };
        let changed = self.pane.changed_key(machine);
        let update = data.needs_update(machine);
        let status = if changed {
            "Key Changed".into()
        } else if update {
            "Update needed".into()
        } else {
            machine.status(!api.server.is_remote(), Utc::now())
        };
        let theme = self.cx.theme();
        let id = machine.id.clone();
        let items = Rc::new(self.actions_for(machine));
        let context = items.clone();
        let menu_id: SharedString = format!("machine-actions-{}", machine.id).into();
        let row_id: SharedString = format!("machine-{}", machine.id).into();
        let menu = Button::new(menu_id)
            .ghost()
            .small()
            .icon(IconName::CircleEllipsis)
            .tooltip("Machine actions")
            .accessibility_label(format!("Actions for {name}"))
            .disabled(self.pane.write.is_some())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| popup(menu, &items));
        let link = row()
            .id(row_id)
            .role(gpui::Role::Button)
            .aria_label(format!("{name}, {subtitle}, {status}. Machine details"))
            .min_w_0()
            .flex_1()
            .gap(px(10.))
            .rounded(px(5.))
            .child(icon(machine_icon(symbol), 18.).text_color(theme.muted_foreground))
            .child(self.pair(name.clone(), subtitle.to_owned()))
            .when(!changed, |r| {
                r.child(self.badge(status, machine.online && !update, false))
            })
            .when(self.pane.write.is_none(), |r| {
                r.focusable()
                    .tab_index(0)
                    .focus_visible(|s| s.bg(theme.list_hover))
                    .cursor_pointer()
                    .hover(|s| s.bg(theme.list_hover))
                    .on_activate(
                        self.cx
                            .listener(move |pane, _, _, cx| pane.open_machine(id.clone(), cx)),
                    )
            })
            .context_menu(move |menu, _, _| popup(menu, &context));
        row()
            .gap(px(8.))
            .child(link)
            .when(changed, |line| line.child(self.review_key_button(machine)))
            .child(menu)
    }

    pub(super) fn review_key_button(&self, machine: &Machine) -> ActionButton {
        let id = machine.id.clone();
        self.button(format!("review-{id}"), "Key Changed", move |pane, cx| {
            pane.review_key(&id, cx)
        })
        .ghost()
        .icon(IconName::ShieldAlert)
        .text_color(self.cx.theme().warning)
        .accessibility_label(format!(
            "Review changed encryption key for {}",
            machine.name
        ))
        .tooltip("Review the changed encryption key in Account")
    }

    fn network(&self) -> Div {
        use crate::network::ServerStatus;
        let target = self.pane.network_target();
        let network = self.pane.network;
        let local = self.pane.api.local_connection().is_some();
        let detail = match self.pane.network_status {
            ServerStatus::Unconfirmed => "App preference changed. Local server update unconfirmed.",
            ServerStatus::Denied if cfg!(target_os = "macos") => {
                "Allow node in System Settings › Privacy & Security › Local Network."
            }
            ServerStatus::Denied => "Allow the local Codevisor server to access your network.",
            ServerStatus::Normal => network.description(local),
        };
        let description = if self.pane.network_status == ServerStatus::Normal {
            self.note(detail)
        } else {
            self.note(detail).text_color(self.cx.theme().warning)
        };
        let mut line = row().gap(px(10.)).child(
            column()
                .min_w_0()
                .flex_1()
                .gap(px(2.))
                .child("Connect over LAN")
                .child(description.id("lan-description").when(
                    self.pane.network_status != ServerStatus::Normal,
                    |message| message.role(gpui::Role::Alert),
                )),
        );
        if self.pane.network_status == ServerStatus::Denied && cfg!(target_os = "macos") {
            line = line.child(self.button("network-settings", "Open System Settings", |_, cx| {
                cx.open_url("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork");
            }));
        }
        if self.pane.network_status == ServerStatus::Unconfirmed
            && let Some(enabled) = network.choice
        {
            line = line.child(self.button("lan-retry", "Retry", move |pane, cx| {
                if target.current(pane) && pane.network_status == ServerStatus::Unconfirmed {
                    pane.request(Operation::Lan(enabled), cx);
                }
            }));
        }
        line.when(network.available(local), |line| {
            line.child(network.control(
                self.pane.write.is_some(),
                self.cx,
                move |pane, enabled, cx| {
                    if target.current(pane) {
                        pane.request(Operation::Lan(enabled), cx);
                    }
                },
            ))
        })
    }

    pub(super) fn machine_details(&self, id: &str) -> Div {
        let data = &self.pane.data;
        let Some(machine) = data.machine(id) else {
            return self.note("This machine is no longer on your account.");
        };
        let local = !self.pane.api.server.is_remote();
        let changed = self.pane.changed_key(machine);
        let mut info = if changed {
            vec![self.warning("The encryption key changed. Verify the new key in Account before connecting. An unexpected change could mean someone is intercepting your connection.")]
        } else if data.needs_update(machine) {
            vec![self.note(
                "Update Codevisor on this machine to connect. It isn’t advertising a tunnel.",
            )]
        } else {
            vec![self.line("Status", machine.status(local, Utc::now()))]
        };
        if let Some(os) = machine.os.as_deref() {
            info.push(
                self.line(
                    "Operating system",
                    match os {
                        "darwin" => "macOS",
                        "win32" => "Windows",
                        "linux" => "Linux",
                        other => other,
                    }
                    .to_owned(),
                ),
            );
        }
        if let Some(added) = &machine.added_by {
            info.push(self.line("Added by", added.clone()));
        }
        if let Some(last) = &machine.last_seen {
            info.push(self.line("Last seen", date(last)));
        }
        if let Some(origin) = &machine.ephemeral {
            info.push(self.line("Sandbox", origin.provider.clone()));
        }
        if machine.is_current
            && let Some(server) = &data.info
        {
            if !self.pane.api.server.is_relayed() {
                info.push(self.line("Server URL", self.pane.api.server.base_url().to_owned()));
            }
            info.push(self.line("Version", server.version.clone()));
            if let Some(arch) = &server.arch {
                info.push(self.line("Architecture", arch.clone()));
            }
        }
        if !machine.is_current
            && let Some(version) = data.device(machine).and_then(|d| d.app_version.as_ref())
        {
            info.push(self.line("Version", version.clone()));
        }
        info.push(self.line("Machine ID", id.to_owned()));
        let mut actions = self.actions();
        if self.pane.removal(id).is_some() {
            let id = id.to_owned();
            actions = actions.child(
                self.button("disconnect", "Disconnect…", move |pane, cx| {
                    pane.disconnect(&id, cx);
                })
                .danger(),
            );
        }
        if data
            .device(machine)
            .is_some_and(|device| device.ephemeral.is_none())
        {
            let id = id.to_owned();
            actions = actions.child(self.button("edit-machine", "Edit…", move |pane, cx| {
                pane.edit_machine(&id, cx)
            }));
        }
        if changed {
            actions = actions.child(self.review_key_button(machine));
        } else if machine.online && self.pane.remote_available(machine) {
            let id = id.to_owned();
            actions = actions.child(
                self.button("connect", "Connect", move |pane, cx| {
                    pane.open_remote(&id, RemoteDestination::Machine, cx);
                })
                .primary(),
            );
        }
        if machine.online && !changed && self.desktop_available(machine) {
            let id = id.to_owned();
            actions = actions.child(self.button("desktop", "Open Desktop", move |pane, cx| {
                pane.open_remote(&id, RemoteDestination::Desktop, cx);
            }));
        }
        if machine.online
            && !changed
            && self.pane.remote_available(machine)
            && machine.os.as_deref() == Some("linux")
        {
            let id = id.to_owned();
            actions =
                actions.child(
                    self.button("remote-setup", "Desktop Setup…", move |pane, cx| {
                        pane.open_remote(&id, RemoteDestination::DesktopSetup, cx);
                    }),
                );
        }
        let mut body = self
            .stack()
            .child(self.section("Machine", info).child(actions));
        if machine.is_current {
            body = body.child(self.local_details(machine));
        }
        if let Some(roles) = self.machine_roles(machine) {
            body = body.child(roles);
        }
        body
    }
}

pub(super) fn machine_icon(symbol: Option<&str>) -> IconName {
    match symbol {
        Some("laptopcomputer") => IconName::Laptop,
        Some("pc" | "macpro.gen3") => IconName::Computer,
        Some("macmini" | "macstudio") => IconName::HardDrive,
        Some("server.rack") => IconName::Server,
        Some("externaldrive.connected.to.line.below") => IconName::Network,
        Some("cpu") => IconName::Cpu,
        Some("cloud" | "cloud.fill") => IconName::Cloud,
        Some("globe") => IconName::Globe,
        Some("terminal") => IconName::SquareTerminal,
        Some("house") => IconName::House,
        Some("building.2") => IconName::Building2,
        Some("flask") => IconName::FlaskConical,
        _ => IconName::Monitor,
    }
}
