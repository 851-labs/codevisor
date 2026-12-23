use super::Interaction;
use crate::question::Request;
use std::sync::Arc;

#[derive(Clone, Default)]
pub(crate) struct Questions {
    cursor: u64,
    state: State,
}

#[derive(Clone, Default)]
enum State {
    #[default]
    Idle,
    Pending {
        request: Arc<Request>,
        card: Option<Arc<Interaction>>,
    },
    // The answer POST can finish before the socket or a page already in flight.
    Completed(Arc<Request>),
}

impl Questions {
    pub fn current(&self) -> Option<&Request> {
        match &self.state {
            State::Pending { request, .. } => Some(request),
            _ => None,
        }
    }

    pub fn card(&self) -> Option<&Arc<Interaction>> {
        match &self.state {
            State::Pending { card, .. } => card.as_ref(),
            _ => None,
        }
    }

    pub fn accepts(&self, cursor: u64) -> bool {
        cursor >= self.cursor
    }

    fn suppresses(&self, cursor: u64, next: Option<&Request>) -> bool {
        if !self.accepts(cursor) {
            return true;
        }
        match &self.state {
            State::Completed(previous) => {
                next.map_or(cursor == self.cursor, |q| q.same_fields(previous))
            }
            _ => false,
        }
    }

    pub fn update(&mut self, cursor: u64, next: Option<Arc<Request>>) -> bool {
        if self.suppresses(cursor, next.as_deref()) {
            return false;
        }
        self.cursor = cursor;
        let changed = self.current() != next.as_deref();
        if changed || matches!(self.state, State::Completed(_)) {
            self.state = match next {
                Some(request) => State::Pending {
                    card: Interaction::pending(request.clone()).map(Arc::new),
                    request,
                },
                None => State::Idle,
            };
        }
        changed
    }

    pub fn reconcile(&mut self, shown: &Self) {
        if shown.suppresses(self.cursor, self.current()) {
            *self = shown.clone();
        }
    }

    pub fn complete(&mut self, request: &Request) -> bool {
        let State::Pending {
            request: current, ..
        } = &self.state
        else {
            return false;
        };
        if !current.same_fields(request) {
            return false;
        }
        self.state = State::Completed(current.clone());
        true
    }
}
