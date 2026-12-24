use std::collections::{HashMap, hash_map::Entry};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Transition {
    EnterFullScreen,
    ExitFullScreen,
    ExitSimpleFullScreen,
    Deminiaturize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Step {
    Wait,
    OrderOut,
    ExitFullScreen,
    ExitSimpleFullScreen,
    Deminiaturize,
}

struct InFlight {
    transition: Transition,
    hide_on_completion: bool,
}

#[derive(Default)]
pub(super) struct Transitions(HashMap<usize, InFlight>);

impl Transitions {
    pub(super) fn started(&mut self, id: usize, transition: Transition) {
        self.0
            .entry(id)
            .and_modify(|current| current.transition = transition)
            .or_insert(InFlight {
                transition,
                hide_on_completion: false,
            });
    }

    pub(super) fn hide(&mut self, id: usize, next: Step) -> Step {
        if let Some(current) = self.0.get_mut(&id) {
            current.hide_on_completion = true;
            return Step::Wait;
        }
        let transition = match next {
            Step::ExitFullScreen => Transition::ExitFullScreen,
            Step::ExitSimpleFullScreen => Transition::ExitSimpleFullScreen,
            Step::Deminiaturize => Transition::Deminiaturize,
            _ => return next,
        };
        self.0.insert(
            id,
            InFlight {
                transition,
                hide_on_completion: true,
            },
        );
        next
    }

    pub(super) fn finished(&mut self, id: usize, transition: Transition) -> Step {
        let Entry::Occupied(current) = self.0.entry(id) else {
            return Step::Wait;
        };
        if current.get().transition != transition {
            return Step::Wait;
        }
        let finished = current.remove();
        if !finished.hide_on_completion {
            return Step::Wait;
        }
        if transition == Transition::EnterFullScreen {
            return self.hide(id, Step::ExitFullScreen);
        }
        Step::OrderOut
    }

    pub(super) fn show(&mut self, id: usize) {
        if let Some(current) = self.0.get_mut(&id) {
            current.hide_on_completion = false;
        }
    }

    pub(super) fn close(&mut self, id: usize) {
        self.0.remove(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hide_during_entry_exits_once_and_waits_for_that_window_to_finish() {
        let mut windows = Transitions::default();
        windows.started(1, Transition::EnterFullScreen);
        assert_eq!(windows.hide(1, Step::OrderOut), Step::Wait);
        assert_eq!(
            windows.finished(1, Transition::EnterFullScreen),
            Step::ExitFullScreen
        );
        windows.started(1, Transition::ExitFullScreen);
        assert_eq!(windows.hide(1, Step::ExitFullScreen), Step::Wait);
        assert_eq!(windows.finished(2, Transition::ExitFullScreen), Step::Wait);
        assert_eq!(windows.finished(1, Transition::Deminiaturize), Step::Wait);
        assert_eq!(
            windows.finished(1, Transition::ExitFullScreen),
            Step::OrderOut
        );
        assert_eq!(windows.finished(1, Transition::ExitFullScreen), Step::Wait);
    }

    #[test]
    fn reopen_and_close_cancel_only_their_own_pending_hide() {
        let mut windows = Transitions::default();
        assert_eq!(windows.hide(1, Step::Deminiaturize), Step::Deminiaturize);
        assert_eq!(
            windows.hide(2, Step::ExitSimpleFullScreen),
            Step::ExitSimpleFullScreen
        );
        windows.started(3, Transition::ExitFullScreen);
        assert_eq!(windows.hide(3, Step::ExitFullScreen), Step::Wait);
        windows.show(1);
        windows.close(2);
        assert_eq!(
            windows.finished(2, Transition::ExitSimpleFullScreen),
            Step::Wait
        );
        assert_eq!(windows.finished(1, Transition::Deminiaturize), Step::Wait);
        assert_eq!(
            windows.finished(3, Transition::ExitFullScreen),
            Step::OrderOut
        );
    }
}
