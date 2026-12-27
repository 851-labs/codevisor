use super::{FRAME_STEP, Frame, frame_delay};
use crate::desk::{Desk, DeskEvent};
use anyhow::{Result, ensure};
use desktop_bots::{BotAttentionChange, BotEvent, BotListUpdate};
use desktop_chat::FrameDraft;
use desktop_core::Client;
use gpui::{App, Entity, HeadlessAppContext, Subscription, WindowHandle};
use gpui_component::Root;
use std::{
    cell::Cell,
    rc::Rc,
    time::{Duration, Instant},
};
use tokio::runtime::Runtime;

#[derive(Default)]
struct FrameWork {
    passes: u32,
    tasks: Duration,
    check: Duration,
    paint: Duration,
    wait: Duration,
}

impl FrameWork {
    fn report(&self) {
        eprintln!(
            "frame passes {} tasks {}ms check {}ms paint {}ms wait {}ms",
            self.passes,
            self.tasks.as_millis(),
            self.check.as_millis(),
            self.paint.as_millis(),
            self.wait.as_millis(),
        );
    }
}

pub(super) struct FrameDesk {
    view: Entity<Desk>,
    status: Rc<Cell<Capture>>,
    _watches: Vec<Subscription>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Capture {
    AwaitingRoster,
    Ready,
    Failed(&'static str),
}

impl Capture {
    fn receive(self, client: &Client, update: &BotListUpdate) -> Self {
        if self != Self::AwaitingRoster {
            return Self::Failed("The bot roster changed during capture.");
        }
        let list = &update.list;
        if client.is_worktree_preview()
            && client.connection_id() == update.connection
            && client.matches_server(&list.server, Some(&list.installation), None)
            && list.valid()
        {
            return Self::Ready;
        }
        Self::Failed("The bot roster did not come from the verified worktree.")
    }
}

impl FrameDesk {
    pub(super) fn observe(view: Entity<Desk>, bots: bool, cx: &mut App) -> Self {
        let status = Rc::new(Cell::new(if bots {
            Capture::AwaitingRoster
        } else {
            Capture::Ready
        }));
        let identity = status.clone();
        let mut watches = vec![cx.subscribe(&view, move |_, event: &DeskEvent, _| {
            if matches!(event, DeskEvent::IdentityMismatch) {
                identity.set(Capture::Failed("The worktree machine changed."));
            }
        })];
        if bots {
            let sidebar = view.read(cx).bot_list();
            let client = view.read(cx).connected_client();
            let roster = status.clone();
            watches.push(cx.subscribe(&sidebar, move |_, event: &BotListUpdate, _| {
                roster.set(roster.get().receive(&client, event));
            }));
            let action = status.clone();
            watches.push(cx.subscribe(&sidebar, move |_, _: &BotEvent, _| {
                action.set(Capture::Failed("A bot action interrupted the frame."));
            }));
            let attention = status.clone();
            watches.push(cx.subscribe(&sidebar, move |_, _: &BotAttentionChange, _| {
                attention.set(Capture::Failed("Bot attention changed during capture."));
            }));
        }
        Self {
            view,
            status,
            _watches: watches,
        }
    }

    pub(super) fn check(&self) -> Result<()> {
        if let Capture::Failed(message) = self.status.get() {
            anyhow::bail!("{message}");
        }
        Ok(())
    }

    fn verify_bots(
        &self,
        spec: &Frame,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
    ) -> Result<()> {
        app.run_until_parked();
        self.check()?;
        ensure!(
            self.status.get() == Capture::Ready,
            "No verified bot roster was received."
        );
        let current = app.update_window(handle.into(), |_, window, cx| {
            self.view
                .update(cx, |desk, cx| desk.bots_frame_ready(spec, window, cx))
        })??;
        ensure!(current, "The Bots view changed during capture.");
        self.check()
    }

    pub(super) fn settle(
        &self,
        spec: &Frame,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        runtime: &Runtime,
    ) -> Result<()> {
        let started = Instant::now();
        let mut draft = spec.draft.as_deref().map(FrameDraft::new);
        let mut settled = 0;
        let mut work = FrameWork::default();
        loop {
            work.passes += 1;
            let pass = Instant::now();
            app.run_until_parked();
            let parked = Instant::now();
            work.tasks += parked - pass;
            self.check()?;
            let ready = app.update_window(handle.into(), |_, window, cx| {
                let ready = self.view.update(cx, |desk, cx| {
                    desk.frame_ready(spec, draft.as_mut(), window, cx)
                })?;
                let checked = Instant::now();
                work.check += checked - parked;
                window.simulate_next_frame(cx);
                window.refresh();
                window.draw(cx).clear(cx);
                work.paint += checked.elapsed();
                Ok::<_, anyhow::Error>(ready)
            })??;
            self.check()?;
            settled = if ready { settled + 1 } else { 0 };
            if settled >= 4 {
                if spec.bots {
                    self.verify_bots(spec, app, handle)?;
                }
                if spec.timings {
                    work.report();
                }
                return Ok(());
            }
            ensure!(
                started.elapsed() < Duration::from_secs(45),
                "The requested view did not finish loading."
            );
            let advance = Instant::now();
            app.advance_clock(FRAME_STEP);
            work.tasks += advance.elapsed();
            let delay = frame_delay(ready, pass.elapsed());
            let start = Instant::now();
            if spec.bots && !ready {
                runtime.block_on(async { tokio::time::sleep(delay).await });
            } else if !delay.is_zero() {
                std::thread::sleep(delay);
            }
            work.wait += start.elapsed();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_one_fresh_list_event_from_the_bound_connection_can_complete_a_bots_frame() {
        let machine = serde_json::from_value(json!({
            "id":"desk", "machineId":"install", "name":"Studio", "version":"1", "platform":"linux"
        }))
        .unwrap();
        let connect = || Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
        let client = connect();
        let mut update = BotListUpdate {
            connection: client.connection_id(),
            list: serde_json::from_value(json!({
                "server":"desk", "installation":"install", "name":"Studio", "entries":[]
            }))
            .unwrap(),
        };
        let waiting = Capture::AwaitingRoster;
        assert!(matches!(
            waiting.receive(&client, &update),
            Capture::Failed(_)
        ));
        client.bind_local(&machine).unwrap();
        let loaded = waiting.receive(&client, &update);
        assert_eq!(loaded, Capture::Ready);
        assert!(matches!(
            loaded.receive(&client, &update),
            Capture::Failed(_)
        ));
        let replacement = connect();
        replacement.bind_local(&machine).unwrap();
        let stale = waiting.receive(&replacement, &update);
        assert!(matches!(stale, Capture::Failed(_)));
        assert!(matches!(
            stale.receive(&client, &update),
            Capture::Failed(_)
        ));
        update.list.installation = "old".into();
        assert!(matches!(
            waiting.receive(&client, &update),
            Capture::Failed(_)
        ));
    }
}
