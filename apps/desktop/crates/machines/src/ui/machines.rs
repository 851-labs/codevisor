use super::controls::{MenuItem, popup};
use super::*;
use crate::machine::{Invite, Machine, date};
use chrono::{Local, Utc};
use std::rc::Rc;

impl View<'_, '_> {
    pub(super) fn machines(&self) -> Div {
        let data = &self.pane.data;
        let mut rows: Vec<_> = data
            .machines
            .iter()
            .filter(|m| m.ephemeral.is_none())
            .map(|m| self.machine_row(m))
            .collect();
        if rows.is_empty() {
            rows.push(self.note("No machines connected"));
        }
        let section = self.section("Machines", rows)
            .child(self.note("To add a machine, install Codevisor on it and run codevisor auth login to sign in to your Codevisor Cloud account."));
        let cloud = match &data.link {
            Some(link) if link.connected => "Connected",
            Some(link) => link.state.as_deref().unwrap_or("Disconnected"),
            None => "Unavailable",
        };
        let mut settings = vec![self.network()];
        let roles = data
            .roles
            .as_ref()
            .map(|roles| {
                let count = roles.roles.iter().filter(|r| r.held).count();
                format!("{count} held on this machine")
            })
            .unwrap_or_else(|| "Unavailable".into());
        settings.push(
            self.link("roles", self.pair("Machine Roles", roles), |pane, cx| {
                pane.show(Page::Roles, cx)
            }),
        );
        settings.push(self.line("Codevisor Cloud", cloud.to_owned()));
        self.stack()
            .child(section)
            .child(self.section("", settings).child(
                self.note(
                    "Connect to your machines directly over the local network when available.",
                ),
            ))
    }

    pub(super) fn machine_menu(&self) -> AnyElement {
        let mut items = vec![
            self.item("Connect to Server…", |pane, cx| {
                pane.edit(Editor::direct(), cx)
            }),
            self.item("Add via SSH…", |pane, cx| pane.edit(Editor::ssh(), cx)),
            self.item("Create Invite…", |pane, cx| {
                pane.request(Operation::Invite, cx)
            }),
        ];
        if self.pane.data.link.as_ref().is_some_and(|l| !l.connected) {
            items.push(self.item("Join with Invite…", |pane, cx| {
                pane.edit(Editor::join(), cx)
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
        if machine.online && self.desktop_available(machine) {
            let id = machine.id.clone();
            items.push(self.item("Open Desktop", move |_, cx| {
                cx.emit(MachineEvent::Desktop(id.clone()))
            }));
        }
        if data
            .presence
            .for_machine(machine, data.info.as_ref())
            .is_some()
        {
            let id = machine.id.clone();
            items.push(self.item("Edit…", move |pane, cx| pane.edit_machine(&id, cx)));
        }
        if machine.can_disconnect() {
            let id = machine.id.clone();
            items.push(
                self.item("Disconnect…", move |pane, cx| {
                    pane.request(Operation::Disconnect(id.clone()), cx)
                })
                .danger(),
            );
        }
        items
    }

    fn desktop_available(&self, machine: &Machine) -> bool {
        if !machine.is_current {
            return true;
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
        let presence = data.presence.for_machine(machine, data.info.as_ref());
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
        let status = machine.status(!api.server.is_remote(), Utc::now());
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
            .min_w_0()
            .flex_1()
            .gap(px(10.))
            .rounded(px(5.))
            .child(icon(machine_icon(symbol), 18.).text_color(theme.muted_foreground))
            .child(self.pair(name.clone(), subtitle.to_owned()))
            .child(self.badge(status, machine.online, false))
            .when(self.pane.write.is_none(), |r| {
                r.cursor_pointer()
                    .hover(|s| s.bg(theme.list_hover))
                    .on_click(
                        self.cx
                            .listener(move |pane, _, _, cx| pane.open_machine(id.clone(), cx)),
                    )
            })
            .context_menu(move |menu, _, _| popup(menu, &context));
        row().gap(px(8.)).child(link).child(menu)
    }

    fn network(&self) -> Div {
        let mut line = row().gap(px(10.)).child(self.pair(
            "Connect over LAN",
            if self.pane.lan.as_ref().is_some_and(|lan| lan.denied) {
                "Allow node in System Settings › Privacy & Security › Local Network."
            } else {
                ""
            },
        ));
        if let Some(lan) = &self.pane.lan {
            if lan.denied && cfg!(target_os = "macos") && !self.pane.api.server.is_remote() {
                line = line.child(self.button("network-settings","Open System Settings",|_,cx| {
                    cx.open_url("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork");
                }));
            }
            return line.child(
                Switch::new("lan")
                    .small()
                    .checked(lan.enabled)
                    .disabled(self.pane.write.is_some())
                    .accessibility_label("Connect over LAN")
                    .on_change(self.cx.listener(|pane, enabled, _, cx| {
                        pane.request(Operation::Lan(*enabled), cx)
                    })),
            );
        }
        line.child(self.button("lan-setup", "Set Up…", |pane, cx| {
            pane.request(Operation::Lan(true), cx)
        }))
    }

    pub(super) fn machine_details(&self, id: &str) -> Div {
        let data = &self.pane.data;
        let Some(machine) = data.machine(id) else {
            return self.note("This machine is no longer on your account.");
        };
        let local = !self.pane.api.server.is_remote();
        let mut info = vec![self.line("Status", machine.status(local, Utc::now()))];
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
        info.push(self.line("Machine ID", id.to_owned()));
        let mut actions = self.actions();
        if machine.can_disconnect() {
            let id = id.to_owned();
            actions = actions.child(
                self.button("disconnect", "Disconnect…", move |pane, cx| {
                    pane.request(Operation::Disconnect(id.clone()), cx);
                })
                .danger(),
            );
        }
        if data
            .presence
            .for_machine(machine, data.info.as_ref())
            .is_some()
        {
            let id = id.to_owned();
            actions = actions.child(self.button("edit-machine", "Edit…", move |pane, cx| {
                pane.edit_machine(&id, cx)
            }));
        }
        if machine.online && self.desktop_available(machine) {
            let id = id.to_owned();
            actions = actions.child(self.button("desktop", "Open Desktop", move |_, cx| {
                cx.emit(MachineEvent::Desktop(id.clone()));
            }));
        }
        let mut body = self
            .stack()
            .child(self.section("Machine", info).child(actions));
        if machine.is_current {
            body = body.child(self.local_details(machine));
        }
        body
    }

    pub(super) fn roles(&self) -> Div {
        let Some(roles) = &self.pane.data.roles else {
            return self.note("Machine roles are unavailable on this server.");
        };
        let mut rows = Vec::new();
        for role in &roles.roles {
            let holder = if role.held {
                "This machine".into()
            } else {
                roles.holder(role.holder.as_deref())
            };
            rows.push(self.line(role.role.clone(), format!("{holder} · v{}", role.version)));
        }
        if rows.is_empty() {
            rows.push(self.note("No machine roles"));
        }
        let mut body = self.stack().child(self.section("Machine Roles", rows));
        if roles.cloud_error.is_some() {
            body = body.child(
                self.note("Cloud roles are unavailable. Check the machine’s Cloud connection."),
            );
        }
        for role in &roles.cloud {
            let mut rows = vec![self.line("Holder", roles.holder(role.holder.as_deref()))];
            if let Some(expires) = &role.lease_expires_at {
                rows.push(self.line("Lease expires", date(expires)));
            }
            if role.handing_off {
                rows.push(self.note("Handing off…"));
            }
            for candidate in &role.candidates {
                let mut detail = candidate.availability.clone();
                if let Some(rank) = candidate.rank {
                    detail.push_str(&format!(" · rank {rank}"));
                }
                if candidate.recent_drops > 0 {
                    detail.push_str(&format!(" · {} recent disconnects", candidate.recent_drops));
                }
                let status = if candidate.online {
                    "Online"
                } else {
                    "Offline"
                };
                rows.push(
                    row()
                        .gap(px(10.))
                        .child(self.pair(roles.holder(Some(&candidate.device_id)), detail))
                        .child(self.badge(status, candidate.online, false)),
                );
            }
            body =
                body.child(self.section(format!("{} · Cloud v{}", role.role, role.version), rows));
        }
        body
    }

    pub(super) fn invite(&self, invite: &Invite) -> Div {
        let expires = invite
            .expires_at
            .with_timezone(&Local)
            .format("%b %-d at %H:%M");
        let body = self.group()
            .child(div().child("On the new machine, run the command below and paste the one-time invite on standard input."))
            .child(self.card(vec![div().child("codevisor auth login --invite -")]))
            .child(self.note(format!("Expires {expires}. Keep this code private.")));
        let footer = self
            .actions()
            .child(self.button("finish-invite", "Done", MachinesPane::back))
            .child(
                self.button("copy-invite", "Copy Invite", MachinesPane::copy_invite)
                    .primary()
                    .disabled(invite.expires_at <= Utc::now()),
            );
        self.sheet("Machine Invite", body, footer)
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
