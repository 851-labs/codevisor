use super::*;
use crate::Preparation;

impl View<'_, '_> {
    pub(super) fn preparation(&self, phase: &Preparation) -> Div {
        let other = self.button("other-server", "Choose Another Server…", Event::Connect);
        match phase {
            Preparation::Waiting(reason) => sheet::layout().child(
                self.sheet(
                    "waiting-server",
                    icon(IconName::Server, 30.),
                    "Waiting for Codevisor Server",
                    reason.clone(),
                )
                .child(self.waiting("Checking the connection…"))
                .child(
                    actions()
                        .child(
                            self.button("check-server", "Check Again", Event::RetryServer)
                                .primary(),
                        )
                        .child(other),
                ),
            ),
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
                    let label = format!("{value} of {total}");
                    let progress = value as f32 / *total as f32;
                    sheet = sheet.child(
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
                                    .id("upgrade-status")
                                    .role(Role::Status)
                                    .aria_label(label),
                            ),
                    );
                }
                sheet::layout().child(sheet).child(other.ghost())
            }
        }
    }
}
