#[cfg(test)]
mod tests;

use super::{Listing, Tree, directory};
use gpui::{App, Context, Task, Window};
use gpui_component::WindowExt;
use std::{ops::Range, rc::Rc};

const FAST: u8 = 4;
const IDLE: u8 = 30;

struct Schedule {
    delay: u8,
    elapsed: u8,
    cursor: usize,
    count: u8,
}

impl Default for Schedule {
    fn default() -> Self {
        Self {
            delay: FAST,
            elapsed: 0,
            cursor: 0,
            count: 1,
        }
    }
}

impl Schedule {
    fn interval(&self) -> u8 {
        self.delay.div_ceil(self.count).max(FAST)
    }

    fn tick(&mut self) -> bool {
        self.elapsed = self.elapsed.saturating_add(1);
        self.elapsed >= self.interval()
    }

    fn choose<'a>(&mut self, folders: &[&'a str]) -> Option<&'a str> {
        self.count = u8::try_from(folders.len()).unwrap_or(u8::MAX).max(1);
        if folders.is_empty() || self.elapsed < self.interval() {
            return None;
        }
        let index = self.cursor % folders.len();
        self.cursor = index + 1;
        self.elapsed = 0;
        Some(folders[index])
    }

    fn finished(&mut self, changed: bool) {
        self.delay = if changed {
            FAST
        } else {
            (self.delay * 2).min(IDLE)
        };
    }
}

#[derive(Default)]
pub(super) struct Observation {
    pub(super) visible: Range<usize>,
    schedule: Schedule,
    pending: Option<Task<()>>,
}

impl Observation {
    pub(super) fn reset(&mut self) {
        self.pending = None;
        self.schedule = Schedule::default();
    }
}

impl Tree {
    fn idle(&self) -> bool {
        !self.hidden
            && !self.busy
            && !self.transfers.running()
            && !self.transfers.selecting()
            && self.form.is_none()
            && self.query_task.is_none()
            && self.loading.is_empty()
            && !self.model.searching
            && self.message.is_none()
    }

    fn visible(&self, folder: &str) -> bool {
        self.model
            .visible_folders(self.observation.visible.clone())
            .contains(&folder)
    }

    pub(crate) fn poll_files(
        &mut self,
        dirty: bool,
        live: &Rc<dyn Fn(&App) -> bool>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.idle()
            || window.has_active_prompt()
            || window.has_active_dialog(cx)
            || !self.focus.is_rendered(window)
        {
            return false;
        }
        if dirty {
            self.refresh(cx);
            return true;
        }
        if self.observation.pending.is_some() || !self.observation.schedule.tick() {
            return false;
        }
        let folders = self.model.visible_folders(self.observation.visible.clone());
        let Some(folder) = self
            .observation
            .schedule
            .choose(&folders)
            .map(str::to_owned)
        else {
            return false;
        };
        let client = self.client.clone();
        let live = Rc::clone(live);
        let url = directory::entries(&folder);
        self.observation.pending = Some(cx.spawn_in(window, async move |weak, cx| {
            let result =
                desktop_core::background(async move { client.get::<Listing>(&url).await }).await;
            let _ = cx.update(|window, cx| {
                let _ = weak.update(cx, |this, cx| {
                    this.observation.pending = None;
                    if !window.is_window_active()
                        || !this.focus.is_rendered(window)
                        || !this.idle()
                        || !this.can_activate(window, cx)
                        || !live(cx)
                        || !this.visible(&folder)
                    {
                        return;
                    }
                    let change = result
                        .ok()
                        .and_then(|listing| this.model.update_visible(&folder, listing));
                    this.observation.schedule.finished(change.is_some());
                    if let Some(removed) = change {
                        this.retire(&removed);
                        cx.notify();
                    }
                });
            });
        }));
        false
    }
}
