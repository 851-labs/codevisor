use super::*;
use std::sync::{Arc, OnceLock};

pub(super) struct Lookup<T> {
    result: Arc<OnceLock<Result<T, ()>>>,
    _task: Task<()>,
}

impl<T: Send + Sync + 'static> Lookup<T> {
    pub fn start(
        cx: &mut Context<SettingsPane>,
        work: impl Future<Output = Result<T>> + Send + 'static,
    ) -> Self {
        let result = Arc::new(OnceLock::new());
        let target = Arc::downgrade(&result);
        let task = desktop_ui::run(cx, work, move |_, response, _| {
            if let Some(target) = target.upgrade() {
                let _ = target.set(response.map_err(|_| ()));
            }
        });
        Self {
            result,
            _task: task,
        }
    }

    pub fn get(&self) -> Option<&Result<T, ()>> {
        self.result.get()
    }
}

#[cfg(test)]
impl<T> Lookup<T> {
    pub fn pending() -> Self {
        Self {
            result: Arc::new(OnceLock::new()),
            _task: Task::ready(()),
        }
    }

    pub fn complete(&self, response: Result<T, ()>) {
        assert!(self.result.set(response).is_ok());
    }
}
