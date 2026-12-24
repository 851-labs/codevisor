use super::{ActivityKey, Background, Inspector, Job, Scope};
use crate::sidebar::Tab;
use gpui::Context;

pub(super) struct Controls {
    pub(super) output: bool,
    pub(super) stop: bool,
}

impl Controls {
    pub(super) const COMMAND: Self = Self {
        output: true,
        stop: true,
    };
}

impl Background {
    pub(super) fn controls(&self) -> Controls {
        Controls {
            output: self.has_output == Some(true),
            stop: self.can_stop == Some(true),
        }
    }
}

impl Job {
    pub(super) fn controls(&self) -> Controls {
        Controls {
            output: false,
            stop: self.state == "running",
        }
    }
}

impl Inspector {
    fn controls(&self, key: &ActivityKey) -> Option<Controls> {
        if self.tab != Tab::Info {
            return None;
        }
        let title = if key.scope == Scope::Chat {
            "Jobs"
        } else {
            "Tasks"
        };
        if self.collapsed.contains(title) {
            return None;
        }
        match &key.scope {
            Scope::Tasks(route) if self.clients.task_route() == Some(route) => {
                let task = self
                    .data
                    .tasks
                    .iter()
                    .find(|task| task.key(route) == *key)?;
                Some(task.controls())
            }
            Scope::Workspace => {
                self.data
                    .commands
                    .iter()
                    .find(|command| command.key(&self.workspace_id) == *key)?;
                Some(Controls::COMMAND)
            }
            Scope::Chat => {
                let job = self.data.jobs.iter().find(|job| job.key() == *key)?;
                Some(job.controls())
            }
            _ => None,
        }
    }

    pub(super) fn select_activity(
        &mut self,
        key: &ActivityKey,
        open: bool,
        cx: &mut Context<Self>,
    ) {
        if open {
            let Some(controls) = self.controls(key) else {
                return;
            };
            self.close_activity();
            self.detail = Some(key.clone());
            if controls.output {
                self.load_output(key.clone(), cx);
            }
        } else if self.detail.as_ref() == Some(key) {
            self.close_activity();
        }
        cx.notify();
    }

    pub(super) fn showing(&self, key: &ActivityKey) -> bool {
        self.detail.as_ref() == Some(key) && self.controls(key).is_some()
    }

    pub(super) fn can_stop(&self, key: &ActivityKey) -> bool {
        self.detail.as_ref() == Some(key)
            && self.controls(key).is_some_and(|controls| controls.stop)
    }

    pub(in crate::sidebar) fn reconcile_activity(&mut self) {
        let Some(key) = &self.detail else { return };
        match self.controls(key) {
            None => self.close_activity(),
            Some(controls) if !controls.output => self.clear_output(),
            _ => {}
        }
    }

    pub(in crate::sidebar) fn follow_activity(&mut self, cx: &mut Context<Self>) {
        if let Some(key) = self.detail.as_ref()
            && self.controls(key).is_some_and(|controls| controls.output)
        {
            self.load_output(key.clone(), cx);
        }
    }
}
