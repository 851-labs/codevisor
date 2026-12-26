use super::*;
use actions::Request;
use desktop_ui::Spinner;
use desktop_ui::permissions::{ACCESSIBILITY, PermissionLink, SCREEN_RECORDING};
use gpui_component::tooltip::Tooltip;
use gpui_kit_assets::IconName;

impl Screen for Builtin {
    fn title(&self) -> Option<&str> {
        Some(&self.server.name)
    }

    fn in_progress(&self) -> bool {
        self.machines.iter().any(|machine| {
            matches!(&machine.state, State::Ready { availability, .. } if availability.mark == Mark::Connecting)
        })
    }

    fn body(&self, ui: &Ui) -> Div {
        let mut machines = Vec::new();
        let mut permissions = Vec::new();
        for (index, machine) in self.machines.iter().enumerate() {
            machines.push(machine.row(ui, index));
            machine.permissions(ui, &mut permissions);
        }
        ui.stack()
            .child(ui.section("Machines", machines))
            .when(!permissions.is_empty(), |view| {
                view.child(ui.section("Permissions", permissions))
            })
            .child(ui.section("", self.server.list_rows(ui, self.automations)))
    }
}

impl Machine {
    fn row(&self, ui: &Ui, index: usize) -> Div {
        let line = match &self.state {
            State::Ready {
                target,
                availability,
                setup,
            } if target.active(ui.pane) => target.controls(ui, availability, *setup),
            State::Offline => ui.line(self.name.clone(), "Unreachable"),
            State::Direct { .. } => ui
                .line(
                    self.name.clone(),
                    "Manage this plugin on that machine or connect through Codevisor Cloud.",
                )
                .child(ui.button(
                    format!("connect-machine-{index}"),
                    "Machines…",
                    Action::go(Page::Tab(SettingsTab::Machines)),
                )),
            State::Failed => ui
                .line(
                    self.name.clone(),
                    "Couldn’t verify this machine’s plugin settings.",
                )
                .child(
                    ui.button(
                        format!("retry-machine-{index}"),
                        "Retry",
                        Action::new(SettingsPane::refresh),
                    )
                    .accessibility_label(format!("Retry loading plugin settings on {}", self.name)),
                ),
            State::Unapproved | State::Ready { .. } => ui
                .line(
                    self.name.clone(),
                    "Connect and verify this machine to manage the plugin.",
                )
                .child(ui.button(
                    format!("connect-machine-{index}"),
                    "Machines…",
                    Action::go(Page::Tab(SettingsTab::Machines)),
                )),
        };
        row()
            .gap(px(10.))
            .child(icon(IconName::Monitor, 16.).text_color(ui.cx.theme().muted_foreground))
            .child(line.flex_1().min_w_0())
    }

    fn permissions(&self, ui: &Ui, rows: &mut Vec<Div>) {
        match &self.state {
            State::Ready { target, setup:Setup::LocalMac, .. } if target.active(ui.pane) => {
                rows.push(target.permission(
                    ui, ACCESSIBILITY, IconName::CircleUser, "Required to read and interact with controls",
                ));
                rows.push(target.permission(
                    ui, SCREEN_RECORDING, IconName::Eye, "Needed to see app windows",
                ));
                rows.push(ui.note(format!(
                    "In System Settings, allow access for the Codevisor app running Computer Use on {}. Restart that app after changing Screen Recording.",
                    self.name
                )));
            }
            State::Ready { target, .. } if !target.active(ui.pane) => (),
            State::Ready {setup:Setup::RemoteMac,..} | State::Direct {mac_permissions:true} => rows.push(ui.line(
                self.name.clone(),
                "On that Mac, open System Settings → Privacy & Security. Enable Accessibility for Codevisor. To see app windows, also grant Screen Recording and restart Codevisor there.",
            )),
            _ => (),
        }
    }
}

impl Target {
    fn controls(&self, ui: &Ui, availability: &Availability, setup: Setup) -> Div {
        let name = &self.host.name;
        let mut line = row()
            .gap(px(10.))
            .child(div().flex_1().min_w_0().truncate().child(name.clone()));
        match setup {
            Setup::Browser {
                installer: Some(destination),
                ..
            } => {
                let action = self.action(ui, Request::Install(destination));
                line = line.child(
                    ui.button(
                        format!("chrome-{}", self.host.id),
                        "Install Chrome Extension…",
                        action,
                    )
                    .accessibility_label(format!("Install Chrome Extension on {name}"))
                    .tooltip(format!(
                        "Open the {} on {name}",
                        installer_name(destination)
                    )),
                );
            }
            Setup::BrowserFailed => {
                line = line.child(
                    ui.button(
                        format!("retry-chrome-{}", self.host.id),
                        "Retry",
                        Action::new(SettingsPane::refresh),
                    )
                    .accessibility_label(format!("Retry checking Chrome setup on {name}")),
                );
            }
            _ => (),
        }
        let switch = ui.toggle(
            format!("available-{}", self.host.id),
            format!("Available on {name}"),
            availability.switch == Switch::On,
            self.action(ui, Request::Toggle(availability.switch)),
        );
        let line = line
            .child(switch)
            .child(availability.indicator(ui, &self.host.id));
        if setup == Setup::BrowserFailed {
            return column().gap(px(4.)).child(line).child(
                ui.note("Couldn’t check Chrome extension setup.")
                    .text_color(ui.cx.theme().danger),
            );
        }
        if let Some(label) = setup.managed_status() {
            return column().gap(px(4.)).child(line).child(ui.note(label));
        }
        line
    }

    fn permission(
        &self,
        ui: &Ui,
        link: PermissionLink,
        glyph: IconName,
        detail: &'static str,
    ) -> Div {
        let allow = ui
            .button(
                format!("allow-{}-{}", self.host.id, link.title),
                "Open Settings…",
                self.action(ui, Request::Permission(link)),
            )
            .accessibility_label(format!(
                "Open {} settings on {}",
                link.title, self.host.name
            ))
            .tooltip(format!("Open {} in System Settings", link.title));
        row()
            .gap(px(12.))
            .child(
                row()
                    .size(px(26.))
                    .flex_none()
                    .justify_center()
                    .rounded(px(6.))
                    .bg(ui.cx.theme().muted_foreground.opacity(0.12))
                    .child(icon(glyph, 14.)),
            )
            .child(ui.line(link.title, detail).flex_1().min_w_0().child(allow))
    }
}

impl Availability {
    fn indicator(&self, ui: &Ui, machine: &str) -> Div {
        let theme = ui.cx.theme();
        let mark = row().size(px(16.)).justify_center();
        let mark = match self.mark {
            Mark::Ready => mark.child(icon(IconName::CircleCheck, 15.).text_color(theme.success)),
            Mark::Connecting => mark.child(Spinner::new().small()),
            Mark::Attention => {
                mark.child(icon(IconName::CircleAlert, 15.).text_color(theme.warning))
            }
            Mark::Quiet => {
                mark.child(icon(IconName::Circle, 10.).text_color(theme.muted_foreground))
            }
        };
        let status = self.status.clone();
        div().flex_none().child(
            mark.id(format!("plugin-status-{machine}"))
                .role(gpui::Role::Status)
                .aria_label(status.clone())
                .tooltip(move |window, cx| Tooltip::new(status.clone()).build(window, cx)),
        )
    }
}
