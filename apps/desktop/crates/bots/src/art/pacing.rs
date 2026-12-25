use super::Pose;
use gpui::{App, EntityId, Task, Window};
use std::time::{Duration, Instant};

const SETTLE: Duration = Duration::from_secs(1);
const HOLD: Duration = Duration::from_secs(4);

pub(super) fn current(owner: EntityId, requested: Pose, window: &mut Window, cx: &mut App) -> Pose {
    let state = window.use_keyed_state(("mascot-motion", owner), cx, |_, _| Stage {
        pace: Pacer::new(requested, Instant::now()),
        timer: None,
    });
    if state.read(cx).pace.target() != requested {
        state.update(cx, |stage, cx| {
            match stage.pace.request(requested, Instant::now()) {
                Change::Show => stage.timer = None,
                Change::KeepDeadline => {}
                Change::Schedule(delay) => {
                    let timer = cx.background_executor().timer(delay);
                    stage.timer = Some(cx.spawn(async move |weak, cx| {
                        timer.await;
                        let _ = weak.update(cx, |stage, cx| {
                            stage.pace.advance(Instant::now());
                            cx.notify();
                        });
                    }));
                }
            }
        });
    }
    state.read(cx).pace.shown
}

struct Stage {
    pace: Pacer,
    timer: Option<Task<()>>,
}

struct Pacer {
    shown: Pose,
    queued: Option<Pose>,
    first: bool,
    since: Instant,
}

#[derive(Debug, Eq, PartialEq)]
enum Change {
    Show,
    KeepDeadline,
    Schedule(Duration),
}

impl Pacer {
    fn new(shown: Pose, now: Instant) -> Self {
        Self {
            shown,
            queued: None,
            first: true,
            since: now,
        }
    }

    fn target(&self) -> Pose {
        self.queued.unwrap_or(self.shown)
    }

    fn request(&mut self, pose: Pose, now: Instant) -> Change {
        if pose == self.shown {
            self.queued = None;
            return Change::Show;
        }
        if self.queued.replace(pose).is_some() {
            return Change::KeepDeadline;
        }
        let remaining = HOLD.saturating_sub(now.saturating_duration_since(self.since));
        Change::Schedule(if self.first {
            SETTLE
        } else {
            remaining.max(SETTLE)
        })
    }

    fn advance(&mut self, now: Instant) {
        if let Some(next) = self.queued.take() {
            self.shown = next;
            self.first = false;
            self.since = now;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_appearance_is_immediate_and_a_transient_change_is_cancelled() {
        let start = Instant::now();
        let mut pace = Pacer::new(Pose::Idle, start);
        assert_eq!(pace.shown, Pose::Idle);
        assert_eq!(pace.request(Pose::Working, start), Change::Schedule(SETTLE));
        assert_eq!(pace.shown, Pose::Idle);
        assert_eq!(pace.request(Pose::Idle, start), Change::Show);
        pace.advance(start + SETTLE);
        assert_eq!(pace.shown, Pose::Idle);
        assert_eq!(
            pace.request(Pose::Working, start + SETTLE),
            Change::Schedule(SETTLE)
        );
    }

    #[test]
    fn later_changes_hold_for_four_seconds_and_only_play_the_latest_request() {
        let start = Instant::now();
        let mut pace = Pacer::new(Pose::Figure, start);
        pace.request(Pose::Working, start);
        let shown = start + SETTLE;
        pace.advance(shown);
        assert_eq!(
            pace.request(Pose::Waiting, shown + SETTLE),
            Change::Schedule(HOLD - SETTLE)
        );
        assert_eq!(
            pace.request(Pose::Idle, shown + SETTLE * 2),
            Change::KeepDeadline
        );
        assert_eq!(pace.shown, Pose::Working);
        assert_eq!(pace.target(), Pose::Idle);
        pace.advance(shown + HOLD);
        assert_eq!(pace.shown, Pose::Idle);
        assert_eq!(
            pace.request(Pose::Waiting, shown + HOLD * 2),
            Change::Schedule(SETTLE)
        );
    }
}
