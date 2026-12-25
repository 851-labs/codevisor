use crate::platform::ScrollPosition;

#[derive(Default)]
pub(super) struct Reload {
    revision: u64,
    phase: Phase,
}

#[derive(Default)]
enum Phase {
    #[default]
    New,
    Visible,
    Reading,
    Measured(Option<ScrollPosition>),
    Loading(Option<ScrollPosition>),
    Restoring,
}

#[derive(Debug, PartialEq)]
pub(super) enum Step {
    Load,
    Measure,
    Wait,
}

impl Reload {
    pub(super) fn next(&mut self, revision: u64) -> Step {
        if revision <= self.revision {
            return Step::Wait;
        }
        let position = match self.phase {
            Phase::New => None,
            Phase::Visible => {
                self.phase = Phase::Reading;
                return Step::Measure;
            }
            Phase::Measured(position) => position,
            _ => return Step::Wait,
        };
        self.revision = revision;
        self.phase = Phase::Loading(position);
        Step::Load
    }

    pub(super) fn loading(&self) -> bool {
        matches!(self.phase, Phase::Loading(_))
    }

    pub(super) fn loaded(&mut self) -> Option<ScrollPosition> {
        let Phase::Loading(position) = self.phase else {
            return None;
        };
        self.phase = if position.is_some() {
            Phase::Restoring
        } else {
            Phase::Visible
        };
        position
    }

    pub(super) fn complete(&mut self, position: Option<ScrollPosition>) {
        self.phase = match self.phase {
            Phase::Reading => Phase::Measured(position),
            Phase::Restoring => Phase::Visible,
            _ => return,
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_new_revisions_request_a_position() {
        let mut state = Reload::default();
        assert_eq!(state.next(3), Step::Load);
        assert_eq!(state.next(4), Step::Wait);
        assert!(state.loading());
        assert!(state.loaded().is_none());
        assert!(!state.loading());
        assert_eq!(state.next(3), Step::Wait);
        assert_eq!(state.next(2), Step::Wait);
        assert_eq!(state.next(4), Step::Measure);
    }

    #[test]
    fn a_burst_of_edits_loads_the_latest_document_before_measuring_again() {
        let mut state = Reload::default();
        let saved = ScrollPosition::read("[-8.5,1475.25]").unwrap();
        assert_eq!(state.next(1), Step::Load);
        state.loaded();
        assert_eq!(state.next(2), Step::Measure);
        assert_eq!(state.next(3), Step::Wait);
        state.complete(Some(saved));
        assert_eq!(state.next(4), Step::Load);
        assert_eq!(state.next(5), Step::Wait);
        assert_eq!(state.loaded(), Some(saved));
        assert_eq!(state.loaded(), None);
        assert_eq!(state.next(6), Step::Wait);
        state.complete(None);
        assert_eq!(state.next(4), Step::Wait);
        assert_eq!(state.next(6), Step::Measure);
    }

    #[test]
    fn a_missing_measurement_never_prevents_the_next_revision() {
        let mut state = Reload::default();
        state.loaded();
        assert_eq!(state.next(1), Step::Load);
        state.loaded();
        assert_eq!(state.next(2), Step::Measure);
        state.complete(None);
        assert_eq!(state.next(2), Step::Load);
        assert_eq!(state.loaded(), None);
        assert_eq!(state.next(3), Step::Measure);
    }
}
