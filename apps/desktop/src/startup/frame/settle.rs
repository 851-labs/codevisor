use super::{FRAME_STEP, Frame, FrameFind, frame_delay};
use crate::{
    desk::{Desk, DeskEvent},
    picker::{Palette, RefreshWorkspaces},
};
use anyhow::{Context as _, Result, ensure};
use desktop_bots::{BotAttentionChange, BotEvent, BotListUpdate};
use desktop_chat::FrameDraft;
use desktop_core::Client;
use gpui::{
    App, Entity, EntityId, FocusHandle, HeadlessAppContext, Subscription, WeakEntity, Window,
    WindowHandle,
};
use gpui_component::Root;
use std::{
    cell::{Cell, OnceCell},
    rc::Rc,
    time::{Duration, Instant},
};
use tokio::runtime::Runtime;

const READY_FRAMES: u8 = 4;

impl Frame {
    pub(super) fn frame_draft(&self) -> Option<FrameDraft<'_>> {
        let text = self.draft.as_deref();
        if self.bots
            && let Some(path) = &self.attachment
        {
            return Some(FrameDraft::with_image(text, path));
        }
        text.map(FrameDraft::new)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FrameStatus {
    Loading,
    Layout,
    Ready,
}

impl FrameStatus {
    pub(crate) fn from_layout(ready: bool) -> Self {
        if ready { Self::Ready } else { Self::Layout }
    }
}

#[derive(Default)]
struct FrameWork {
    passes: u32,
    draws: u32,
    loading: bool,
    settled: u8,
    tasks: Duration,
    check: Duration,
    paint: Duration,
    wait: Duration,
}

impl FrameWork {
    fn draw(&mut self, status: FrameStatus, render: impl FnOnce()) {
        self.passes += 1;
        self.settled = if status == FrameStatus::Ready {
            self.settled + 1
        } else {
            0
        };
        let loading = status == FrameStatus::Loading;
        if loading && self.loading {
            return;
        }
        self.loading = loading;
        self.draws += 1;
        let started = Instant::now();
        render();
        self.paint += started.elapsed();
    }

    fn report(&self) {
        eprintln!(
            "frame passes {} draws {} tasks {}ms check {}ms paint {}ms wait {}ms",
            self.passes,
            self.draws,
            self.tasks.as_millis(),
            self.check.as_millis(),
            self.paint.as_millis(),
            self.wait.as_millis(),
        );
    }
}

pub(crate) enum FrameOverlay {
    Find(FrameFind),
    Line(FocusHandle),
    Palette(FramePalette),
    NewProject(EntityId, bool),
    Rename(FrameRename),
}

pub(crate) struct FramePalette {
    pub picker: EntityId,
    pub input: FocusHandle,
    pub content: FocusHandle,
    pub query: Option<String>,
}

pub(crate) struct FrameRename {
    pub dialog: EntityId,
    pub workspace: String,
    pub content: FocusHandle,
}

pub(super) struct FrameDesk<'a> {
    view: Entity<Desk>,
    draft: Option<FrameDraft<'a>>,
    overlay: Option<FrameOverlay>,
    hover_palette: Option<Rc<OnceCell<WeakEntity<Palette>>>>,
    status: Rc<Cell<Capture>>,
    _watches: Vec<Subscription>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Capture {
    AwaitingRoster { needs_composer: bool },
    Ready,
    Failed(&'static str),
}

impl Capture {
    fn receive(self, client: &Client, update: &BotListUpdate) -> Self {
        let Self::AwaitingRoster { needs_composer } = self else {
            return Self::Failed("The bot roster changed during capture.");
        };
        let list = &update.list;
        if client.is_worktree_preview()
            && client.connection_id() == update.connection
            && client.matches_server(&list.server, Some(&list.installation), None)
            && list.valid()
        {
            if needs_composer && list.is_empty() {
                return Self::Failed("A Bots draft requires an active bot in this worktree.");
            }
            return Self::Ready;
        }
        Self::Failed("The bot roster did not come from the verified worktree.")
    }
}

impl<'a> FrameDesk<'a> {
    pub(super) fn observe(view: Entity<Desk>, spec: &'a Frame, cx: &mut App) -> Self {
        let draft = spec.frame_draft();
        let status = Rc::new(Cell::new(if spec.bots || spec.palette {
            Capture::AwaitingRoster {
                needs_composer: spec.bots && draft.is_some(),
            }
        } else {
            Capture::Ready
        }));
        let identity = status.clone();
        let mut watches = vec![cx.subscribe(&view, move |_, event: &DeskEvent, _| {
            if matches!(event, DeskEvent::IdentityMismatch) {
                identity.set(Capture::Failed("The worktree machine changed."));
            }
        })];
        if spec.bots || spec.palette {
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
        let hover_palette = (spec.palette && spec.hover.is_some() && !spec.variants.is_empty())
            .then(|| {
                let picker = Rc::new(OnceCell::new());
                let observed = picker.clone();
                watches.push(cx.observe_new::<Palette>(move |_, _, cx| {
                    let _ = observed.set(cx.weak_entity());
                }));
                picker
            });
        Self {
            view,
            draft,
            overlay: None,
            hover_palette,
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

    pub(super) fn apply_display(
        &self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<()> {
        if let Some(palette) = &self.hover_palette {
            let picker = palette
                .get()
                .and_then(WeakEntity::upgrade)
                .context("The hovered Command Palette closed before the next variant.")?;
            ensure!(
                matches!(&self.overlay, Some(FrameOverlay::Palette(frame)) if frame.picker == picker.entity_id()),
                "The hovered Command Palette changed before the next variant."
            );
            picker.update(cx, |picker, cx| {
                picker.reset_frame_cursor(cx);
                cx.emit(RefreshWorkspaces);
            });
        }
        self.view
            .update(cx, |desk, cx| desk.apply_frame_display(spec, window, cx))
    }

    fn ready(&mut self, spec: &Frame, window: &mut Window, cx: &mut App) -> Result<FrameStatus> {
        self.view.update(cx, |desk, cx| {
            desk.frame_ready(spec, self.draft.as_mut(), self.overlay.as_ref(), window, cx)
        })
    }

    fn verify_view(
        &mut self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        spec: &Frame,
    ) -> Result<()> {
        app.run_until_parked();
        self.check()?;
        ensure!(
            self.status.get() == Capture::Ready,
            "No verified bot roster was received."
        );
        let current =
            app.update_window(handle.into(), |_, window, cx| self.ready(spec, window, cx))??;
        ensure!(
            current == FrameStatus::Ready,
            "The requested view changed during capture."
        );
        self.check()
    }

    pub(super) fn settle(
        &mut self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        runtime: &Runtime,
        spec: &Frame,
    ) -> Result<()> {
        let started = Instant::now();
        let mut work = FrameWork::default();
        loop {
            let pass = Instant::now();
            app.run_until_parked();
            let parked = Instant::now();
            work.tasks += parked - pass;
            self.check()?;
            let ready = app.update_window(handle.into(), |_, window, cx| {
                let status = match self.ready(spec, window, cx)? {
                    FrameStatus::Ready if self.status.get() != Capture::Ready => {
                        FrameStatus::Layout
                    }
                    status => status,
                };
                work.check += parked.elapsed();
                work.draw(status, || {
                    window.simulate_next_frame(cx);
                    window.refresh();
                    window.draw(cx).clear(cx);
                });
                Ok::<_, anyhow::Error>(status == FrameStatus::Ready)
            })??;
            self.check()?;
            if work.settled >= READY_FRAMES {
                if spec.uses_snapshot() || spec.wants_overlay() || spec.tool_result.is_some() {
                    self.verify_view(app, handle, spec)?;
                }
                if spec.opens_desk_overlay() && self.overlay.is_none() {
                    self.overlay = Some(app.update_window(handle.into(), |_, window, cx| {
                        self.view
                            .update(cx, |desk, cx| desk.open_frame_overlay(spec, window, cx))
                    })??);
                    work.settled = 0;
                    continue;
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
            if spec.uses_snapshot() && !ready {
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
    fn data_waits_paint_once_and_layout_or_focus_work_always_draws() {
        use FrameStatus::*;
        let mut work = FrameWork::default();
        let mut draws = vec![];
        for (pass, phase) in [
            Loading, Loading, Loading, Layout, Layout, Loading, Loading, Ready,
        ]
        .into_iter()
        .enumerate()
        {
            work.draw(phase, || draws.push(pass));
        }
        assert_eq!(draws, [0, 3, 4, 5, 7]);
        assert_eq!((work.passes, work.draws), (8, 5));
    }

    #[test]
    fn only_consecutive_ready_draws_count_toward_capture() {
        use FrameStatus::*;
        for interrupted in [Loading, Layout] {
            let mut work = FrameWork::default();
            let mut rendered = 0;
            for phase in [Ready, Ready, Ready, interrupted, Ready, Ready, Ready] {
                work.draw(phase, || rendered += 1);
                assert!(work.settled < READY_FRAMES);
            }
            work.draw(Ready, || rendered += 1);
            assert_eq!((work.settled, rendered), (READY_FRAMES, 8));
        }
    }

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
        let waiting = Capture::AwaitingRoster {
            needs_composer: false,
        };
        assert!(matches!(
            waiting.receive(&client, &update),
            Capture::Failed(_)
        ));
        client.bind_local(&machine).unwrap();
        let loaded = waiting.receive(&client, &update);
        assert_eq!(loaded, Capture::Ready);
        let draft = Capture::AwaitingRoster {
            needs_composer: true,
        };
        assert!(matches!(
            draft.receive(&client, &update),
            Capture::Failed(_)
        ));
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
