mod log;
#[cfg(test)]
mod tests;
mod view;

use self::log::Log;
use gpui::{App, Context, Entity, EventEmitter, ScrollHandle, Task, prelude::*};
use std::time::{Duration, Instant};
use tokio::sync::watch;

pub struct WorktreeProgress(watch::Sender<Snapshot>);
pub struct WorktreeChanged;

pub struct LiveWorktree {
    updates: watch::Receiver<Snapshot>,
    last: Stage,
    last_second: u64,
    has_log: bool,
    expanded: bool,
    scroll: ScrollHandle,
    _observe: Task<()>,
}

impl EventEmitter<WorktreeChanged> for LiveWorktree {}

#[derive(Default)]
struct Snapshot {
    stage: Stage,
    log: Log,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Stage {
    #[default]
    Waiting,
    Running(Instant),
    Complete(Duration),
    Failed,
    Interrupted,
}

impl Stage {
    fn title(self) -> String {
        match self {
            Self::Waiting => String::new(),
            Self::Running(start) => super::title(
                "worktree.setup",
                "running",
                start.elapsed().as_millis() as f64,
            ),
            Self::Complete(elapsed) => {
                super::title("worktree.setup", "completed", elapsed.as_millis() as f64)
            }
            Self::Failed => super::title("worktree.setup", "failed", 0.),
            Self::Interrupted => "Couldn’t confirm worktree setup".into(),
        }
    }

    fn disclose(self, previous: Self, expanded: bool) -> bool {
        if self == previous {
            return expanded;
        }
        matches!(self, Self::Failed | Self::Interrupted)
    }
}

impl WorktreeProgress {
    pub fn start(&self) {
        self.0.send_if_modified(|snapshot| {
            if snapshot.stage != Stage::Waiting {
                return false;
            }
            snapshot.stage = Stage::Running(Instant::now());
            true
        });
    }

    pub fn append(&self, line: &str) {
        let Some(text) = log::plain(line) else {
            return;
        };
        self.0.send_if_modified(move |snapshot| {
            if !matches!(snapshot.stage, Stage::Running(_)) {
                return false;
            }
            snapshot.log.push(text);
            true
        });
    }

    pub fn succeeded(self) {
        self.finish(Stage::Complete);
    }

    pub fn failed(self, message: &str) -> String {
        let mut reason = String::new();
        self.0.send_modify(|snapshot| {
            reason = snapshot.log.failure(message);
            snapshot.stage = Stage::Failed;
        });
        reason
    }

    fn finish(&self, end: impl FnOnce(Duration) -> Stage) {
        self.0.send_if_modified(|snapshot| {
            let Stage::Running(start) = snapshot.stage else {
                return false;
            };
            snapshot.stage = end(start.elapsed());
            true
        });
    }
}

impl Drop for WorktreeProgress {
    fn drop(&mut self) {
        self.finish(|_| Stage::Interrupted);
    }
}

impl LiveWorktree {
    pub fn observe(cx: &mut App) -> (Entity<Self>, WorktreeProgress) {
        let (sender, mut updates) = watch::channel(Snapshot::default());
        let view = cx.new(|cx: &mut Context<Self>| Self {
            updates: updates.clone(),
            scroll: ScrollHandle::new(),
            expanded: false,
            last: Stage::Waiting,
            last_second: 0,
            has_log: false,
            _observe: cx.spawn(async move |weak, cx| {
                let mut running = false;
                loop {
                    tokio::select! {
                        changed = updates.changed() => if changed.is_err() {return;},
                        _ = cx.background_executor().timer(Duration::from_secs(1)), if running => {}
                    }
                    let stage = updates.borrow_and_update().stage;
                    running = matches!(stage, Stage::Running(_));
                    if weak.update(cx, |view, cx| view.refresh(stage, cx)).is_err() || !running {
                        return;
                    }
                    cx.background_executor()
                        .timer(Duration::from_millis(75))
                        .await;
                }
            }),
        });
        (view, WorktreeProgress(sender))
    }

    pub fn running(&self) -> bool {
        matches!(self.updates.borrow().stage, Stage::Running(_))
    }

    fn refresh(&mut self, stage: Stage, cx: &mut Context<Self>) {
        let (new_lines, has_log) = {
            let data = self.updates.borrow_and_update();
            (data.has_changed(), data.log.len() > 0)
        };
        let first = has_log && !self.has_log;
        self.has_log = has_log;
        let elapsed = match stage {
            Stage::Running(at) => at.elapsed().as_secs(),
            _ => 0,
        };
        let tick = elapsed != self.last_second;
        self.last_second = elapsed;
        if self.expanded
            && new_lines
            && self.scroll.max_offset().y + self.scroll.offset().y <= gpui::px(2.)
        {
            self.scroll.scroll_to_bottom();
        }
        if self.last != stage {
            self.expanded = stage.disclose(self.last, self.expanded);
            if self.expanded {
                self.scroll.scroll_to_bottom();
            }
            self.last = stage;
            cx.emit(WorktreeChanged);
            cx.notify();
        } else if tick || first || (self.expanded && new_lines) {
            cx.notify();
        }
    }
}
