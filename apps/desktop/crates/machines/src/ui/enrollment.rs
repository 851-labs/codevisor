use super::*;
use crate::{
    RemoteDestination,
    invite::{Invite, LOGIN},
};
use crate::{enrollment::Installing, machine::Added};
use chrono::{Local, Utc};

impl View<'_, '_> {
    pub(super) fn installing(&self, installation: &Installing) -> Div {
        let seconds = installation.started.elapsed().as_secs();
        let detail = if installation.desktop {
            "The server is handling SSH installation, Cloud registration and Linux desktop setup."
        } else {
            "The server is handling SSH installation and Cloud registration."
        };
        let body = self
            .group()
            .child(
                row()
                    .id("ssh-progress")
                    .role(gpui::Role::Status)
                    .aria_label("Waiting for SSH installation")
                    .gap(px(10.))
                    .child(Spinner::new())
                    .child(self.pair(installation.destination.clone(), "Waiting for the server"))
                    .child(self.note(format!("{}:{:02} elapsed", seconds / 60, seconds % 60))),
            )
            .child(self.note(detail))
            .child(self.note("Stopping the request won’t undo changes already made on the host."));
        let actions = self.actions().child(
            self.button("stop-enrollment", "Stop Waiting", MachinesPane::back)
                .disabled(false),
        );
        self.sheet("Adding Machine", body, actions)
    }

    pub(super) fn added(&self, added: &Added) -> Div {
        let available = self.pane.data.enrolled(&added.machine.id);
        let machine = available.unwrap_or(&added.machine);
        let setup_failed = added.desktop.as_deref() == Some("not-set-up");
        let theme = self.cx.theme();
        let symbol = if setup_failed {
            icon(IconName::TriangleAlert, 28.).text_color(theme.warning)
        } else {
            icon(IconName::CircleCheck, 28.).text_color(theme.success)
        };
        let body = self
            .group()
            .child(
                row()
                    .gap(px(12.))
                    .child(symbol)
                    .child(div().min_w_0().flex_1().child(added.message())),
            )
            .when(available.is_none(), |body| {
                body.child(self.note("Waiting for the machine list to update…"))
            })
            .when(self.pane.data.needs_update(machine), |body| {
                body.child(self.note("Update Codevisor on this machine to connect."))
            })
            .when(available.is_some() && !machine.online, |body| {
                body.child(
                    self.note("The machine is offline. Its actions will appear when it connects."),
                )
            });
        let mut actions =
            self.actions()
                .child(self.button("added-done", "Done", MachinesPane::back));
        if available.is_some() {
            let id = machine.id.clone();
            actions =
                actions.child(
                    self.button("added-details", "Machine Details", move |pane, cx| {
                        pane.open_machine(id.clone(), cx);
                    }),
                );
        }
        if available.is_some() && self.pane.changed_key(machine) {
            actions = actions.child(self.review_key_button(machine));
        } else if available.is_some() && machine.online && self.pane.remote_available(machine) {
            let id = machine.id.clone();
            let (title, destination) = match added.desktop.as_deref() {
                Some("ready") => ("Open Desktop", RemoteDestination::Desktop),
                Some("not-set-up") => ("Finish Setup…", RemoteDestination::DesktopSetup),
                _ => ("Connect", RemoteDestination::Machine),
            };
            actions = actions.child(
                self.button("added-open", title, move |pane, cx| {
                    pane.open_remote(&id, destination.clone(), cx);
                })
                .primary(),
            );
        }
        self.sheet("Machine Added", body, actions)
    }

    pub(super) fn invite(&self, invite: &Invite) -> Div {
        let expires = invite
            .expires_at
            .with_timezone(&Local)
            .format("%b %-d at %H:%M");
        let left = invite.remaining(Utc::now()).unwrap_or_default();
        let body = self
            .group()
            .child(div().child(format!(
                "On the new machine, run this command to join your account on {}.",
                invite.code.origin
            )))
            .when_some(invite.code.warning(), |body, text| {
                body.child(self.warning(text))
            })
            .child(self.card(vec![
                    row()
                        .gap(px(6.))
                        .child(
                            div()
                                .flex_1()
                                .font_family(self.cx.theme().mono_font_family.clone())
                                .child(LOGIN),
                        )
                        .child(self.icon_button(
                            "copy-login",
                            IconName::Copy,
                            "Copy command",
                            |pane, cx| {
                                cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                                    LOGIN.into(),
                                ));
                                pane.message = Some("Command copied.".into());
                                cx.notify();
                            },
                        )),
                ]))
            .child(
                self.note("Paste the one-time invite into the running command. Keep it private."),
            )
            .child(self.line(
                format!("Expires {expires}"),
                format!("{}:{:02} left", left / 60, left % 60),
            ));
        let footer = self
            .actions()
            .child(self.button("finish-invite", "Done", MachinesPane::back))
            .child(
                self.button("copy-invite", "Copy Invite", MachinesPane::copy_invite)
                    .primary()
                    .disabled(left == 0),
            );
        self.sheet("Machine Invite", body, footer)
    }
}
