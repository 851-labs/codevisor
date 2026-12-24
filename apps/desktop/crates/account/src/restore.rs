use crate::{Origin, Problem, Result, Token};
use gpui::Task;
use std::{sync::Arc, time::Duration};

pub(crate) const INITIAL_DELAY: Duration = Duration::from_secs(1);
const MAX_DELAY: Duration = Duration::from_secs(60);

pub(crate) fn next_delay(delay: Duration) -> Duration {
    (delay * 2).min(MAX_DELAY)
}

#[derive(Default)]
pub(crate) enum Restore {
    #[default]
    Fresh,
    Discovering(Arc<Attempt>),
    Checking {
        owner: Arc<Attempt>,
        _task: Task<()>,
    },
    Waiting {
        owner: Arc<Attempt>,
        problem: Problem,
        timer: Option<Task<()>>,
    },
    Closed,
}

#[derive(Clone)]
pub(crate) struct Attempt {
    origin: Origin,
    api: Option<Origin>,
    token: Token,
    pub delay: Duration,
}

pub(crate) enum Retry {
    Manual,
    NetworkChanged,
    Timer(Arc<Attempt>),
}

impl Restore {
    pub fn begin(&mut self, origin: &Origin, token: Token) -> bool {
        if !matches!(self, Self::Fresh) || !origin.is_persistent() {
            return false;
        }
        *self = Self::Discovering(Arc::new(Attempt {
            origin: origin.clone(),
            api: None,
            token,
            delay: INITIAL_DELAY,
        }));
        true
    }

    pub fn pending(&self) -> bool {
        !matches!(self, Self::Fresh | Self::Closed)
    }

    pub fn waiting_to_retry(&self) -> bool {
        matches!(self, Self::Waiting { timer: Some(_), .. })
    }

    pub fn cancel(&mut self) -> bool {
        let pending = self.pending();
        *self = Self::Closed;
        pending
    }

    pub fn check(
        &mut self,
        origin: &Origin,
        api: &Origin,
        start: impl FnOnce(Token, Arc<Attempt>) -> Task<()>,
    ) -> Result<()> {
        let Self::Discovering(owner) = self else {
            return Ok(());
        };
        let changed_api = owner.api.as_ref().is_some_and(|pinned| pinned != api);
        if &owner.origin != origin || !api.is_persistent() || changed_api {
            self.cancel();
            return Err(Problem::Origin);
        }
        Arc::make_mut(owner).api.get_or_insert_with(|| api.clone());
        *self = Self::Checking {
            _task: start(owner.token.clone(), owner.clone()),
            owner: owner.clone(),
        };
        Ok(())
    }

    pub fn discovery_failed(
        &mut self,
        error: Problem,
        schedule: impl FnOnce(Duration, Arc<Attempt>) -> Task<()>,
    ) -> bool {
        let Self::Discovering(owner) = self else {
            return false;
        };
        let problem = match error {
            Problem::Expired => Problem::Discovery,
            other => other,
        };
        *self = Self::waiting(owner, problem, schedule);
        true
    }

    pub fn complete<T>(
        &mut self,
        attempt: &Arc<Attempt>,
        result: Result<T>,
        schedule: impl FnOnce(Duration, Arc<Attempt>) -> Task<()>,
    ) -> Option<Result<T>> {
        let Self::Checking { owner, .. } = self else {
            return None;
        };
        if !Arc::ptr_eq(owner, attempt) {
            return None;
        }
        match result {
            Ok(_) | Err(Problem::Expired) => {
                *self = Self::Closed;
                Some(result)
            }
            Err(problem) => {
                *self = Self::waiting(owner, problem, schedule);
                None
            }
        }
    }

    pub fn retry(&mut self, retry: Retry) -> bool {
        let Self::Waiting { owner, timer, .. } = self else {
            return false;
        };
        let delay = match retry {
            Retry::Manual => INITIAL_DELAY,
            Retry::NetworkChanged if timer.is_some() => INITIAL_DELAY,
            Retry::Timer(attempt) if timer.is_some() && Arc::ptr_eq(owner, &attempt) => {
                next_delay(owner.delay)
            }
            _ => return false,
        };
        *self = Self::Discovering(Arc::new(Attempt {
            delay,
            ..owner.as_ref().clone()
        }));
        true
    }

    fn waiting(
        owner: &Arc<Attempt>,
        problem: Problem,
        schedule: impl FnOnce(Duration, Arc<Attempt>) -> Task<()>,
    ) -> Self {
        Self::Waiting {
            owner: owner.clone(),
            problem,
            timer: problem
                .retryable()
                .then(|| schedule(owner.delay, owner.clone())),
        }
    }
}

#[cfg(test)]
mod tests;
