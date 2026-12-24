use super::{ComputerPreview, State};
use crate::{
    api::{Host, Reply, Target},
    session::Snapshot,
};
use gpui::{Context, Task};
use std::time::Duration;
use tokio::{
    sync::watch,
    time::{self, Instant},
};

const ACTIVE_POLL: Duration = Duration::from_secs(3);
const QUIET_POLL: Duration = Duration::from_secs(15);
pub(crate) const HEARTBEAT: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(crate) struct CaptureWait {
    paused: bool,
}

impl CaptureWait {
    pub(crate) fn extension(&mut self, view: &Snapshot, first_frame: Duration) -> Option<Duration> {
        if view.notice.is_some() {
            self.paused = true;
            return Some(HEARTBEAT);
        }
        std::mem::take(&mut self.paused).then_some(first_frame)
    }
}

pub(super) struct Watch {
    turns: watch::Sender<usize>,
    _task: Task<()>,
}

#[derive(Default)]
pub(super) struct Dismissal {
    saw_idle: bool,
}

impl Watch {
    pub fn new(host: Host, running: bool, cx: &mut Context<ComputerPreview>) -> Self {
        let (turns, mut changes) = watch::channel(usize::from(running));
        let task = desktop_ui::run(
            cx,
            async move {
                let mut dismissal = Dismissal::default();
                loop {
                    let response = time::timeout(QUIET_POLL, host.capabilities()).await;
                    if let Ok(Ok(reply)) = response
                        && dismissal.should_reopen(&host.target, &reply)
                    {
                        return Ok(());
                    }
                    next_poll(&mut changes).await;
                }
            },
            |preview, result, cx| {
                if result.is_ok() && matches!(preview.state, State::Dismissed(_)) {
                    preview.attach(cx);
                }
            },
        );
        Self { turns, _task: task }
    }

    pub fn set_turn_running(&self, running: bool) {
        self.turns.send_replace(usize::from(running));
    }
}

impl Dismissal {
    pub fn should_reopen(&mut self, target: &Target, reply: &Reply) -> bool {
        match reply.status.as_str() {
            "available" | "busy" if target.preview_display(reply).is_some() => {
                return self.saw_idle;
            }
            "available" | "busy" | "unavailable" => self.saw_idle = true,
            _ => {}
        }
        false
    }
}

pub(crate) async fn next_poll(turns: &mut watch::Receiver<usize>) {
    let started = Instant::now();
    loop {
        let interval = if *turns.borrow_and_update() > 0 {
            ACTIVE_POLL
        } else {
            QUIET_POLL
        };
        tokio::select! {
            _ = time::sleep_until(started + interval) => return,
            Ok(()) = turns.changed() => {}
        }
    }
}
