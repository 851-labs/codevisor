use super::files::Boot;
use anyhow::Result;
use desktop_core::startup::StartupProgress;
use desktop_onboarding::Preparation;
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Progress {
    #[serde(flatten)]
    pub(super) boot: Boot,
    #[serde(flatten)]
    progress: StartupProgress,
}

impl Progress {
    pub(super) fn phase(&self) -> Result<Option<Preparation>> {
        let Some(step) = self.progress.current()? else {
            return Ok(None);
        };
        if step.failed {
            return Ok(Some(Preparation::Failed(format!(
                "Codevisor Server stopped during startup ({}). Check the development server log and try again.",
                step.label
            ))));
        }
        Ok(Some(Preparation::Starting {
            stage: step.label,
            completed: step.completed,
            total: step.total,
            work: step.work,
        }))
    }
}
