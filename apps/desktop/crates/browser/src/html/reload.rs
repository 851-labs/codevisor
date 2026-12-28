use crate::platform::ScrollPosition;

#[derive(Default)]
pub(super) struct Reload {
    revision: u64,
    phase: Phase,
}

#[derive(Default)]
enum Phase {
    #[default]
    Detached,
    Opening,
    Ready,
    Visible,
    Reading,
    Measured(Option<ScrollPosition>),
    Loading(Option<ScrollPosition>),
    Restoring,
    Failed,
    Unsupported,
}

#[derive(Debug, PartialEq)]
pub(super) enum Step {
    Open,
    Load,
    Measure,
    Wait,
}

impl Reload {
    pub(super) fn next(&mut self, revision: u64) -> Step {
        if revision < self.revision {
            return Step::Wait;
        }
        let position = match self.phase {
            Phase::Detached => return self.open(revision),
            Phase::Ready => None,
            _ if revision == self.revision => return Step::Wait,
            Phase::Failed => return self.open(revision),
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

    fn open(&mut self, revision: u64) -> Step {
        self.revision = revision;
        self.phase = Phase::Opening;
        Step::Open
    }

    pub(super) fn attach<T>(&mut self, result: anyhow::Result<Option<T>>) -> Option<T> {
        match result {
            Ok(Some(view)) => return Some(view),
            Ok(None) => self.phase = Phase::Unsupported,
            Err(_) => self.failed(),
        }
        None
    }

    #[cfg(any(target_os = "macos", test))]
    pub(super) fn can_cover(&self, revision: u64) -> bool {
        self.revision == revision && matches!(self.phase, Phase::Visible | Phase::Restoring)
    }

    pub(super) fn opening(&self) -> bool {
        matches!(self.phase, Phase::Opening)
    }

    pub(super) fn ready(&mut self) {
        if self.opening() {
            self.phase = Phase::Ready;
        }
    }

    pub(super) fn failed(&mut self) {
        self.phase = Phase::Failed;
    }

    pub(super) fn fallback(&self) -> bool {
        matches!(self.phase, Phase::Failed | Phase::Unsupported)
    }

    pub(super) fn can_retry(&self, revision: u64) -> bool {
        self.revision == revision && matches!(self.phase, Phase::Failed)
    }

    pub(super) fn retry(&mut self, revision: u64) -> bool {
        if !self.can_retry(revision) {
            return false;
        }
        self.phase = Phase::Detached;
        true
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

    fn opened(revision: u64) -> Reload {
        let mut state = Reload::default();
        assert_eq!(state.next(revision), Step::Open);
        state.ready();
        state
    }

    #[test]
    fn construction_errors_allow_a_retry_with_the_same_or_an_edited_source() {
        for revision in [1, 2] {
            let mut state = Reload::default();
            assert_eq!(state.next(1), Step::Open);
            assert!(
                state
                    .attach::<()>(Err(anyhow::anyhow!("open failed")))
                    .is_none()
            );
            assert!(state.fallback());
            assert_eq!(state.next(1), Step::Wait);
            if revision == 1 {
                assert!(state.retry(1));
            }
            assert_eq!(state.next(revision), Step::Open);
            assert_eq!(state.attach(Ok(Some(42))), Some(42));
            state.ready();
            assert_eq!(state.next(revision), Step::Load);
        }
    }

    #[test]
    fn menus_can_only_cover_the_visible_revision() {
        let mut state = opened(1);
        assert!(!state.can_cover(1));
        assert_eq!(state.next(1), Step::Load);
        assert!(!state.can_cover(1));
        state.loaded();
        assert!(state.can_cover(1));
        assert!(!state.can_cover(2));
        assert_eq!(state.next(2), Step::Measure);
        assert!(!state.can_cover(1));
        state.complete(ScrollPosition::read("[0,300]"));
        assert_eq!(state.next(2), Step::Load);
        state.loaded();
        assert!(state.can_cover(2));
        state.failed();
        assert!(!state.can_cover(2));
    }

    #[test]
    fn a_failed_native_preview_can_reopen_after_a_draft_edit() {
        let mut state = opened(1);
        assert_eq!(state.next(1), Step::Load);
        state.failed();
        assert!(state.fallback());
        assert_eq!(state.next(1), Step::Wait);

        assert_eq!(state.next(2), Step::Open);
        assert_eq!(state.next(2), Step::Wait);
        state.ready();
        assert_eq!(state.next(2), Step::Load);
        assert!(!state.fallback());
    }

    #[test]
    fn a_late_failure_does_not_block_an_edit_waiting_on_the_old_load() {
        let mut state = opened(1);
        assert_eq!(state.next(1), Step::Load);
        assert_eq!(state.next(2), Step::Wait);
        state.failed();
        assert_eq!(state.next(2), Step::Open);
    }

    #[test]
    fn a_failed_open_can_be_retried_once_per_explicit_request() {
        let mut state = Reload::default();
        assert_eq!(state.next(3), Step::Open);
        state.failed();
        assert_eq!(state.next(3), Step::Wait);
        assert!(!state.retry(2));
        assert!(state.retry(3));
        assert!(!state.retry(3));
        assert_eq!(state.next(3), Step::Open);
        state.failed();
        assert_eq!(state.next(3), Step::Wait);
    }

    #[test]
    fn unsupported_previews_keep_the_fallback_across_retries_and_edits() {
        let mut state = Reload::default();
        assert_eq!(state.next(1), Step::Open);
        assert!(state.attach::<()>(Ok(None)).is_none());
        assert!(!state.retry(1));
        assert_eq!(state.next(2), Step::Wait);
        assert!(state.fallback());
    }

    #[test]
    fn only_new_revisions_request_a_position() {
        let mut state = opened(3);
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
        let mut state = opened(1);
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
        let mut state = opened(1);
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
