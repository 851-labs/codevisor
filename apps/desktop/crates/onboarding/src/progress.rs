use crate::api::{FirstRunStatus, Found, State};
use std::time::Duration;

const PACE: Duration = Duration::from_millis(140);
const CATCH_UP: Duration = Duration::from_millis(800);
const SETTLE: Duration = Duration::from_millis(400);
const MAXIMUM_VISIBLE: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Running,
    Done,
    Skipped,
    Failed,
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    #[default]
    Paused,
    WaitingForFolder,
    FolderDelayed,
    Working,
    Slow,
    Settling,
    Ready,
    Failed(Kind),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Harnesses,
    Projects,
    Models,
}

pub(crate) struct Row<'a> {
    pub kind: Kind,
    pub title: &'static str,
    pub state: Option<Step>,
    pub found: &'a [Found],
}

#[derive(Default)]
pub(crate) struct Progress {
    phase: Phase,
    since: Duration,
    harnesses: Reveal,
    projects: Reveal,
}

#[derive(Default)]
struct Reveal {
    visible: usize,
    batch: Option<Batch>,
}

struct Batch {
    start: Duration,
    initial: usize,
    done: bool,
}

impl Progress {
    pub(crate) fn phase(&self) -> Phase {
        self.phase
    }

    pub(crate) fn pause(&mut self, now: Duration, waiting_for_folder: bool) -> Option<Duration> {
        self.harnesses.batch = None;
        self.projects.batch = None;
        if !waiting_for_folder {
            self.enter(Phase::Paused, now);
            return None;
        }
        if self.phase == Phase::FolderDelayed {
            return None;
        }
        self.enter(Phase::WaitingForFolder, now);
        self.until(now, MAXIMUM_VISIBLE, Phase::FolderDelayed)
    }

    pub(crate) fn advance(
        &mut self,
        now: Duration,
        status: &FirstRunStatus,
        models: Step,
        reduce_motion: bool,
    ) -> Option<Duration> {
        let next_name = self.reveal(now, status, reduce_motion);
        let rows = self.rows(status, models);
        if let Some(failed) = rows.iter().find(|row| row.state == Some(Step::Failed)) {
            self.enter(Phase::Failed(failed.kind), now);
            return None;
        }
        if rows.iter().all(Row::complete) {
            if reduce_motion || matches!(self.phase, Phase::Ready | Phase::Slow) {
                self.enter(Phase::Ready, now);
                return None;
            }
            self.enter(Phase::Settling, now);
            return self.until(now, SETTLE, Phase::Ready);
        }
        if self.phase == Phase::Slow {
            return next_name;
        }
        self.enter(Phase::Working, now);
        let timeout = self.until(now, MAXIMUM_VISIBLE, Phase::Slow);
        next_name.into_iter().chain(timeout).min()
    }

    pub(crate) fn rows<'a>(&self, status: &'a FirstRunStatus, models: Step) -> [Row<'a>; 3] {
        let harnesses = self.harnesses.row(
            Kind::Harnesses,
            status.harnesses_step(),
            status.harnesses.as_deref().unwrap_or_default(),
        );
        let mut projects =
            self.projects
                .row(Kind::Projects, status.projects_step(), &status.projects);
        if !harnesses.complete() {
            projects.state = None;
            projects.found = &[];
        }
        let models = Row {
            kind: Kind::Models,
            title: "Loading models",
            state: projects.complete().then_some(models),
            found: &[],
        };
        [harnesses, projects, models]
    }

    fn reveal(
        &mut self,
        now: Duration,
        status: &FirstRunStatus,
        reduce_motion: bool,
    ) -> Option<Duration> {
        let count = status.harnesses.as_ref().map_or(0, Vec::len);
        let harnesses = status.harnesses_step();
        let next = self.harnesses.advance(now, count, harnesses, reduce_motion);
        if next.is_some() || !harnesses.complete() {
            return next;
        }
        self.projects.advance(
            now,
            status.projects.len(),
            status.projects_step(),
            reduce_motion,
        )
    }

    fn enter(&mut self, phase: Phase, now: Duration) {
        if self.phase != phase {
            self.phase = phase;
            self.since = now;
        }
    }

    fn until(&mut self, now: Duration, limit: Duration, next: Phase) -> Option<Duration> {
        let deadline = self.since + limit;
        if now < deadline {
            return Some(deadline - now);
        }
        self.enter(next, now);
        None
    }
}

impl Reveal {
    fn advance(
        &mut self,
        now: Duration,
        target: usize,
        state: Step,
        reduce_motion: bool,
    ) -> Option<Duration> {
        if reduce_motion || target <= self.visible || matches!(state, Step::Skipped | Step::Failed)
        {
            self.visible = target;
            self.batch = None;
            return None;
        }

        let done = state == Step::Done;
        if self.batch.as_ref().is_none_or(|batch| batch.done != done) {
            self.batch = Some(Batch {
                start: now,
                initial: self.visible,
                done,
            });
        }
        let batch = self.batch.as_ref()?;
        let count = target - batch.initial;
        let pace = if done {
            PACE.min(CATCH_UP / u32::try_from(count).unwrap_or(u32::MAX))
        } else {
            PACE
        };
        let elapsed = now.saturating_sub(batch.start);
        let ticks = elapsed
            .as_nanos()
            .checked_div(pace.as_nanos())
            .unwrap_or(count as u128);
        if ticks >= count as u128 {
            self.visible = target;
            self.batch = None;
            return None;
        }
        self.visible = batch.initial + ticks as usize;
        Some(pace * (ticks as u32 + 1) - elapsed)
    }

    fn row<'a>(&self, kind: Kind, mut step: Step, found: &'a [Found]) -> Row<'a> {
        let visible = self.visible.min(found.len());
        if step == Step::Done && visible < found.len() {
            step = Step::Running;
        }
        Row {
            kind,
            title: match kind {
                Kind::Harnesses => "Finding your harnesses",
                Kind::Projects => "Adding recent projects",
                Kind::Models => "Loading models",
            },
            state: Some(step),
            found: &found[..visible],
        }
    }
}

impl Row<'_> {
    pub(crate) fn complete(&self) -> bool {
        self.state.is_some_and(Step::complete)
    }
}

impl Step {
    fn complete(self) -> bool {
        matches!(self, Self::Done | Self::Skipped)
    }
}

impl FirstRunStatus {
    fn harnesses_step(&self) -> Step {
        match (&self.harnesses, self.state) {
            (Some(_), _) => Step::Done,
            (_, State::Running) => Step::Running,
            (_, State::Failed) => Step::Failed,
            _ => Step::Skipped,
        }
    }

    fn projects_step(&self) -> Step {
        match self.state {
            State::Running => Step::Running,
            State::Failed => Step::Failed,
            State::NotApplicable => Step::Skipped,
            State::Done if !self.folders.is_empty() => Step::Running,
            State::Done => Step::Done,
        }
    }
}
