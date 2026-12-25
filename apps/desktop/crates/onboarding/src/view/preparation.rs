use super::*;
use crate::Preparation;

impl View<'_, '_> {
    pub(super) fn preparation(&self, phase: &Preparation) -> Div {
        let other = self.button("other-server", "Choose Another Server…", Event::Connect);
        match phase {
            Preparation::WaitingForProcess | Preparation::Waiting(_) => sheet::layout().child(
                self.sheet(
                    "waiting-server",
                    icon(IconName::Server, 30.),
                    "Waiting for Codevisor Server",
                    if let Preparation::Waiting(reason) = phase {
                        reason.clone()
                    } else {
                        "Start this worktree’s server with bun run dev. Codevisor will connect when it’s ready.".into()
                    },
                )
                .child(self.waiting("Checking the connection…"))
                .child(self.server_actions()),
            ),
            Preparation::Starting {
                stage,
                completed,
                total,
                work,
            } => {
                let label = match work {
                    Some((done, count)) => format!("{stage} · {done} of {count}"),
                    None => (*stage).to_owned(),
                };
                sheet::layout().child(
                    self.sheet(
                        "starting-server",
                        icon(IconName::Server, 30.),
                        "Starting Codevisor Server",
                        label,
                    )
                    .child(self.server_progress(*completed, *total, "startup-status"))
                    .child(self.server_actions()),
                )
            }
            Preparation::MissingGit => self.git_help().child(other.ghost()),
            Preparation::Failed(message) => self.failure_page(
                FailureStage::Server,
                "Codevisor Couldn’t Start",
                message,
                Event::RetryServer,
            ),
            Preparation::Migrating {
                name,
                completed,
                total,
                ..
            } => {
                let value = (*completed).min(*total);
                let mut sheet = self.sheet(
                    "migrating",
                    icon(IconName::Database, 30.),
                    "Updating Codevisor Data",
                    name.clone(),
                );
                if *total == 0 {
                    sheet = sheet.child(self.waiting("Updating…"));
                } else {
                    sheet = sheet.child(self.server_progress(value, *total, "upgrade-status"));
                }
                sheet::layout().child(sheet).child(other.ghost())
            }
        }
    }

    fn server_actions(&self) -> Div {
        actions()
            .child(
                self.button("check-server", "Check Again", Event::RetryServer)
                    .primary(),
            )
            .child(self.button("other-server", "Choose Another Server…", Event::Connect))
    }

    fn server_progress(&self, value: u64, total: u64, id: &'static str) -> Div {
        let value = value.min(total);
        let total = total.max(1);
        let label = format!("{value} of {total}");
        let progress = value as f32 / total as f32;
        column()
            .w_full()
            .gap(px(6.))
            .items_center()
            .child(
                div()
                    .h(px(5.))
                    .w_full()
                    .rounded_full()
                    .overflow_hidden()
                    .bg(self.cx.theme().muted)
                    .child(
                        div()
                            .h_full()
                            .w(relative(progress))
                            .bg(self.cx.theme().primary),
                    ),
            )
            .child(
                muted(label.clone(), self.cx)
                    .id(id)
                    .role(Role::Status)
                    .aria_label(label),
            )
    }
}
