use super::*;
use crate::{
    catalog::{Account, Profile},
    machine::date,
    sandbox::{Lifecycle, Log, Sandbox, State, stage_name},
};

impl View<'_, '_> {
    pub(super) fn sandboxes(&self) -> Div {
        let data = &self.pane.data;
        let catalog = &data.catalog;
        if let Some(consent) = &data.consent
            && !consent.agreed
        {
            return self.enable_sandboxes(consent.statement_version);
        }
        let mut body = self.stack();
        if !data.sandboxes.is_empty() || !catalog.profiles.is_empty() {
            let mut rows: Vec<_> = data.sandboxes.iter().map(|s| self.sandbox_row(s)).collect();
            if rows.is_empty() {
                rows.push(self.note("No sandboxes running"));
            }
            body = body.child(self.section("Sandboxes", rows).when(
                !catalog.profiles.is_empty(),
                |section| {
                    section.child(self.actions().child(self.button(
                        "new-sandbox",
                        "New Sandbox…",
                        |pane, cx| pane.launch(None, cx),
                    )))
                },
            ));
        }
        if catalog.accounts.is_empty() && catalog.profiles.is_empty() {
            let mut empty = self.empty(
                "No Sandbox Providers",
                "Add a provider to run chats in a sandbox.",
            );
            if !catalog.vendors.providers.is_empty() {
                empty = empty.child(
                    self.button("add-provider", "Add Provider…", |pane, cx| {
                        pane.show(Page::Vendors, cx)
                    })
                    .primary(),
                );
            } else {
                empty =
                    empty.child(self.button("retry-providers", "Refresh", MachinesPane::refresh));
            }
            return body.child(empty);
        }
        for account in &catalog.accounts {
            body = body.child(self.provider(account));
        }
        let other: Vec<_> = catalog
            .profiles
            .iter()
            .filter(|p| {
                p.account_id
                    .as_deref()
                    .and_then(|id| catalog.account(id))
                    .is_none()
            })
            .map(|p| self.orphan(p))
            .collect();
        if !other.is_empty() {
            body = body.child(self.section("Other Profiles", other));
        }
        body
    }

    fn empty(&self, title: &'static str, detail: &'static str) -> Div {
        column()
            .w_full()
            .min_h(px(300.))
            .items_center()
            .justify_center()
            .gap(px(10.))
            .child(icon(IconName::Package, 42.).text_color(self.cx.theme().muted_foreground))
            .child(self.heading(title).text_size(px(16.)))
            .child(self.note(detail).max_w(px(360.)).text_center())
    }

    fn enable_sandboxes(&self, version: u32) -> Div {
        if version != Consent::VERSION {
            return self.empty(
                "Sandboxes",
                "Update Codevisor to review the latest sandbox statement.",
            );
        }
        self.empty(
            "Sandboxes",
            "Sandboxes run from Codevisor Cloud, which keeps your keys and sign-ins.",
        )
        .child(
            self.button("enable", "Continue", move |pane, cx| {
                pane.request(Operation::Enable(version), cx)
            })
            .primary(),
        )
    }

    pub(super) fn vendors(&self) -> Div {
        let rows = self
            .pane
            .data
            .catalog
            .vendors
            .providers
            .iter()
            .map(|vendor| {
                let id = vendor.id.clone();
                let label = row()
                    .gap(px(8.))
                    .child(icon(vendor_icon(&id), 17.))
                    .child(div().truncate().child(vendor.display_name.clone()))
                    .when(!vendor.tested, |line| line.child(self.note("Untested")));
                self.link(format!("vendor-{id}"), label, move |pane, cx| {
                    pane.edit_provider(&id, None, cx)
                })
            })
            .collect();
        let footer =
            self.actions()
                .child(self.button("cancel-vendor", "Cancel", MachinesPane::back));
        self.sheet("Choose a Sandbox Vendor", self.card(rows), footer)
    }

    fn provider(&self, account: &Account) -> Div {
        let catalog = &self.pane.data.catalog;
        let title = catalog.title(account, &self.pane.data.machines);
        let available = catalog.vendor(&account.provider).is_some();
        let mut rows: Vec<_> = catalog
            .profiles
            .iter()
            .filter(|p| p.account_id.as_ref() == Some(&account.id))
            .map(|p| {
                if available {
                    self.profile_row(p, account)
                } else {
                    self.orphan(p)
                }
            })
            .collect();
        if rows.is_empty() {
            rows.push(self.note("No profiles yet"));
        }
        let header = row()
            .gap(px(6.))
            .child(icon(vendor_icon(&account.provider), 15.))
            .child(self.heading(title).truncate());
        let mut body = self.group().child(header).child(self.card(rows));
        if !available {
            body = body.child(self.note("This vendor isn’t available on the connected server."));
        }
        let id = account.id.clone();
        let mut actions = self.actions().child(
            self.button(format!("delete-{id}"), "Delete…", move |pane, cx| {
                pane.request(Operation::DeleteProvider(id.clone()), cx);
            })
            .tooltip("Delete this provider and its profiles"),
        );
        if available {
            let id = account.id.clone();
            let vendor = account.provider.clone();
            actions =
                actions.child(self.button(format!("edit-{id}"), "Edit…", move |pane, cx| {
                    pane.edit_provider(&vendor, Some(&id), cx)
                }));
            let id = account.id.clone();
            actions = actions.child(self.button(
                format!("add-profile-{id}"),
                "Add Profile…",
                move |pane, cx| {
                    pane.open_profile(id.clone(), None, cx);
                },
            ));
        }
        body.child(actions)
    }

    fn profile_row(&self, profile: &Profile, account: &Account) -> Div {
        let profile_id = profile.id.clone();
        let account_id = account.id.clone();
        let availability = self
            .pane
            .data
            .catalog
            .unavailable(&profile.id)
            .unwrap_or_default();
        self.link(
            format!("profile-{profile_id}"),
            self.pair(profile.name.clone(), availability.to_owned()),
            move |pane, cx| pane.open_profile(account_id.clone(), Some(profile_id.clone()), cx),
        )
    }

    fn orphan(&self, profile: &Profile) -> Div {
        let id = profile.id.clone();
        row()
            .gap(px(8.))
            .child(self.pair(profile.name.clone(), "Provider unavailable"))
            .child(self.button(
                format!("delete-profile-{id}"),
                "Delete…",
                move |pane, cx| {
                    pane.request(Operation::DeleteProfile(id.clone()), cx);
                },
            ))
    }

    fn sandbox_row(&self, sandbox: &Sandbox) -> Div {
        let id = sandbox.id.clone();
        let detail = sandbox.profile_name.as_ref().unwrap_or(&sandbox.provider);
        let label = row()
            .gap(px(10.))
            .child(icon(vendor_icon(&sandbox.provider), 16.))
            .child(self.pair(sandbox.name.clone(), detail.clone()))
            .child(self.badge(sandbox.status(), sandbox.active(), sandbox.transitioning()));
        self.link(format!("sandbox-{id}"), label, move |pane, cx| {
            pane.open_sandbox(id.clone(), cx)
        })
    }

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
        rows.push(self.line(
            "Project",
            s.project_name.as_ref().unwrap_or(&s.project_id).clone(),
        ));
        if let Some(name) = &s.workspace_name {
            rows.push(self.line("Workspace", name.clone()));
        }
        rows.push(self.line("Created", date(&s.created_at)));
        if let Some(expires) = &s.expires_at {
            rows.push(self.line("Expires", date(expires)));
        }
        if let Some(archived) = &s.archived_at {
            rows.push(self.line("Archived", date(archived)));
        }
        if let Some(error) = &s.error {
            rows.push(self.warning(safe_line(error)));
        }
        if let Some(progress) = &s.clone_progress {
            rows.push(self.note(safe_line(progress)));
        }
        if s.state == State::Archived && s.kept_in_cloud && !s.cloud_recovery {
            rows.push(self.note(
                "Restore this archived workspace on a signed-in device that has its recovery key.",
            ));
        }
        let mut body = self
            .stack()
            .child(self.section("Sandbox", rows).child(self.sandbox_actions(s)));
        let stages: Vec<_> = s
            .stages()
            .into_iter()
            .map(|(stage, step)| {
                let status = match step {
                    Some(step) if step.ended_at.is_some() => "Complete".to_owned(),
                    Some(_) if s.state == State::Failed => "Failed".into(),
                    Some(step) => format!("Started {}", date(&step.started_at)),
                    None => "Pending".into(),
                };
                self.line(stage_name(stage).to_owned(), status)
            })
            .collect();
        if !stages.is_empty() {
            body = body.child(self.section("Setup", stages));
        }
        body.child(self.log(expanded, log))
    }

    fn sandbox_actions(&self, sandbox: &Sandbox) -> Div {
        let mut row = self.actions();
        for action in sandbox.actions() {
            let id = sandbox.id.clone();
            let button = self.button(
                format!("action-{}", action.verb()),
                format!("{}…", action.verb()),
                move |pane, cx| {
                    pane.request(
                        Operation::Lifecycle {
                            id: id.clone(),
                            action,
                        },
                        cx,
                    )
                },
            );
            row = row.child(if action == Lifecycle::Destroy {
                button.danger()
            } else {
                button
            });
        }
        if sandbox.active() {
            if let Some(id) = sandbox
                .machine_id
                .clone()
                .or_else(|| sandbox.device_id.as_ref().map(|id| format!("cloud:{id}")))
            {
                row = row.child(self.button("open-desktop", "Open Desktop", move |_, cx| {
                    cx.emit(MachineEvent::Desktop(id.clone()))
                }));
            }
            if let Some(id) = sandbox.workspace_id.clone() {
                row = row.child(
                    self.button("open-workspace", "Open Workspace", move |_, cx| {
                        cx.emit(MachineEvent::OpenWorkspace(id.clone()))
                    })
                    .primary(),
                );
            }
        }
        row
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
            .gap(px(3.))
            .w_full()
            .p(px(10.))
            .rounded(px(8.))
            .bg(self.cx.theme().colors.list);
        for line in &log.lines {
            let text = format!("{}  {}", stage_name(&line.stage), safe_line(&line.line));
            output = output.child(self.note(text).when(line.stream == "stderr", |label| {
                label.text_color(self.cx.theme().danger)
            }));
        }
        section.child(output)
    }
}

pub(super) fn vendor_icon(id: &str) -> IconName {
    match id {
        "tart" => IconName::Laptop,
        "apple-container" => IconName::Container,
        "tart-orchard" => IconName::Server,
        "runpod" => IconName::Cpu,
        "daytona" => IconName::Box,
        "modal" => IconName::Boxes,
        "instabox" => IconName::Package,
        "vercel" => IconName::Triangle,
        _ => IconName::Cloud,
    }
}

pub(super) fn safe_line(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    const SENSITIVE: &[&str] = &[
        "bearer ",
        "authorization",
        "password",
        "api_key",
        "api-key",
        "apikey",
        "token",
        "invite",
        "secret",
        "private key",
        "cookie:",
        "signature=",
        "access_key",
    ];
    if SENSITIVE.iter().any(|s| lower.contains(s))
        || (lower.contains("://") && (lower.contains('@') || lower.contains('?')))
    {
        return "[redacted]".into();
    }
    raw.chars().filter(|c| !c.is_control()).take(500).collect()
}
