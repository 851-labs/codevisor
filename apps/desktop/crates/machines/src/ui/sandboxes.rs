use super::*;
use crate::{
    catalog::{Account, Profile},
    sandbox::Sandbox,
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
            body = body.child(
                self.section("Sandboxes", rows).when(
                    catalog
                        .profiles
                        .iter()
                        .any(|p| catalog.unavailable(&p.id).is_none()),
                    |section| {
                        section.child(self.actions().child(self.button(
                            "new-sandbox",
                            "New Sandbox…",
                            |pane, cx| pane.launch(None, cx),
                        )))
                    },
                ),
            );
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
                self.link(
                    format!("vendor-{id}"),
                    format!("Set up {}", vendor.display_name),
                    label,
                    move |pane, cx| pane.edit_provider(&id, None, cx),
                )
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
        let edit = self.link(
            format!("profile-{profile_id}"),
            format!("Edit profile {} {availability}", profile.name),
            self.pair(profile.name.clone(), availability.to_owned()),
            move |pane, cx| pane.open_profile(account_id.clone(), Some(profile_id.clone()), cx),
        );
        let id = profile.id.clone();
        row()
            .gap(px(10.))
            .child(edit.flex_1().min_w_0())
            .when(availability.is_empty(), |row| {
                row.child(
                    self.button(format!("launch-{id}"), "New Sandbox…", move |pane, cx| {
                        pane.launch(Some(id.clone()), cx);
                    })
                    .accessibility_label(format!("New sandbox with {}", profile.name)),
                )
            })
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

    pub(super) fn runner_row(&self, sandbox: &Sandbox) -> Div {
        row()
            .gap(px(8.))
            .child(self.sandbox_row(sandbox).min_w_0().flex_1())
            .when_some(self.runner_button(sandbox), |row, button| row.child(button))
    }

    fn sandbox_row(&self, sandbox: &Sandbox) -> Div {
        let id = sandbox.id.clone();
        let detail = sandbox.profile_name.as_ref().unwrap_or(&sandbox.provider);
        let data = &self.pane.data;
        let offline = sandbox.active()
            && sandbox.runner.is_some()
            && data
                .info
                .as_ref()
                .and_then(|info| sandbox.runner_registration(info, &data.presence))
                .is_some_and(|device| !device.online);
        let status = if offline { "Offline" } else { sandbox.status() };
        let label = row()
            .gap(px(10.))
            .child(icon(vendor_icon(&sandbox.provider), 16.))
            .child(self.pair(sandbox.name.clone(), detail.clone()))
            .child(self.badge(
                status,
                sandbox.active() && !offline,
                sandbox.transitioning(),
            ));
        self.link(
            format!("sandbox-{id}"),
            format!("{}, {detail}, {status}", sandbox.name),
            label,
            move |pane, cx| pane.open_sandbox(id.clone(), cx),
        )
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
