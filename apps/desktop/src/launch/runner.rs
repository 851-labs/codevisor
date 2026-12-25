use super::{ActiveDraft, Launcher, Target, composer, sandbox::remote_project};
use anyhow::{Result, ensure};
use desktop_core::navigation::Project;
use desktop_ui::run;
use gpui::Context;

pub(super) fn project(projects: &[Project], machine: &str) -> Result<Target> {
    let project = Project::runner_checkout(projects, machine)?;
    let (selection, directory) = remote_project(projects, machine, &project.id)?;
    Ok(Target::Project(selection, directory))
}

fn accepts(target: &Target, next: &Target) -> bool {
    match target {
        Target::Scratch => true,
        Target::Pending(p) | Target::Project(p, _) => next
            .selection()
            .is_some_and(|selected| selected.id.eq_ignore_ascii_case(&p.id)),
        Target::Pane(_) | Target::Missing(_) => false,
    }
}

pub(super) fn blocked(
    files: bool,
    goal: bool,
    mode: bool,
    harness: Option<&str>,
) -> Option<&'static str> {
    if files {
        Some("This sandbox accepts text only. Remove the attachments to send.")
    } else if goal {
        Some("Goals aren’t available in this sandbox. Turn off Goal to send.")
    } else if mode {
        Some("Clear the chat mode to send to this sandbox.")
    } else if harness.is_some_and(|id| id != "codex") {
        Some("Choose a Codex model to use this sandbox.")
    } else {
        None
    }
}

impl super::Identity {
    pub(super) fn configuration_bound(&self) -> bool {
        self.created() || self.runner_staged()
    }
}

impl ActiveDraft {
    fn targets_runner(&self, has_runner: impl FnOnce(&str) -> bool) -> bool {
        self.identity.runner_staged()
            || self.destination.as_ref().is_some_and(|d| d.runner)
            || self
                .sandbox
                .as_ref()
                .and_then(|plan| plan.sandbox_id())
                .is_some_and(has_runner)
    }

    fn runner_blocker(&self, harness: Option<&str>) -> Option<&'static str> {
        blocked(
            !self.files.is_empty() || self.next.staged_files().next().is_some(),
            self.goal,
            self.mode.is_some(),
            harness.filter(|_| !self.identity.runner_staged()),
        )
    }
}

impl Launcher {
    pub(super) fn runner_destination(&self) -> bool {
        self.client.is_runner() || self.draft.targets_runner(|id| self.fleet.has_runner(id))
    }

    pub(super) fn runner_ready(&self) -> bool {
        !self.client.is_runner()
            || self.draft.identity.created()
            || (self.resolving.is_none() && matches!(self.draft.target, Target::Project(_, _)))
    }

    pub(super) fn runner_blocker(&self) -> Option<&'static str> {
        if !self.runner_destination() {
            return None;
        }
        self.draft
            .runner_blocker(self.selection.model().map(|model| model.harness.as_str()))
    }

    pub(super) fn load_runner_project(&mut self, cx: &mut Context<Self>) {
        if self.resolving.is_some() {
            return;
        }
        let client = self.client.clone();
        let connection = client.connection_id();
        let machine = self.draft.machine.clone();
        self.error = None;
        self.resolving = Some(run(
            cx,
            async move {
                ensure!(
                    client.runner_device() == Some(machine.as_str()),
                    "The sandbox connection changed."
                );
                client.verify_runner().await?;
                let projects: Vec<Project> = client.get("/v1/projects").await?;
                let target = project(&projects, &machine)?;
                client.verify_runner().await?;
                Ok(target)
            },
            move |this, result, cx| {
                this.resolving = None;
                if !this.routed()
                    || this.client.connection_id() != connection
                    || this.sending.is_some()
                {
                    return;
                }
                match result {
                    Ok(target) if accepts(&this.draft.target, &target) => {
                        let text = composer::prompt(this.editor.read(cx));
                        this.draft.retarget(target, &text);
                        this.load_models(cx);
                    }
                    Ok(_) => {
                        this.error = Some(
                            "The sandbox project changed. Reopen the project before sending."
                                .into(),
                        );
                    }
                    Err(error) => this.error = Some(format!("{error:#}")),
                }
                cx.notify();
            },
        ));
        cx.notify();
    }
}

#[cfg(test)]
mod tests;
