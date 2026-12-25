#[cfg(test)]
mod tests;

use super::Tree;
use gpui::{Context, DismissEvent, Entity};
use gpui_component::menu::PopupMenu;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use tokio::sync::Semaphore;

const PARALLEL_BATCHES: usize = 2;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Id(u64);

pub(super) struct Transfers {
    next: u64,
    active: BTreeMap<Id, String>,
    selections: BTreeSet<Id>,
    refresh_pending: bool,
    permits: Arc<Semaphore>,
    pub(super) error: Option<String>,
}

impl Default for Transfers {
    fn default() -> Self {
        Self {
            next: 0,
            active: BTreeMap::new(),
            selections: BTreeSet::new(),
            refresh_pending: false,
            permits: Arc::new(Semaphore::new(PARALLEL_BATCHES)),
            error: None,
        }
    }
}

impl Drop for Transfers {
    fn drop(&mut self) {
        self.permits.close();
    }
}

impl Transfers {
    fn next_id(&mut self) -> Id {
        let id = Id(self.next);
        self.next = self.next.wrapping_add(1);
        id
    }

    pub(super) fn hold_selection(&mut self) -> Id {
        let id = self.next_id();
        self.selections.insert(id);
        id
    }

    pub(super) fn selecting(&self) -> bool {
        !self.selections.is_empty()
    }

    fn release_selection(&mut self, id: Id) -> bool {
        self.selections.remove(&id)
            && !self.selecting()
            && std::mem::take(&mut self.refresh_pending)
    }

    fn refresh_after_upload(&mut self) -> bool {
        self.refresh_pending = self.selecting();
        !self.refresh_pending
    }

    fn start(&mut self, text: String) -> Id {
        if self.active.is_empty() {
            self.error = None;
        }
        let id = self.next_id();
        self.active.insert(id, text);
        id
    }

    pub(super) fn finish(&mut self, id: Id, error: Option<String>) {
        if self.active.remove(&id).is_some() && error.is_some() {
            self.error = error;
        }
    }

    pub(super) fn running(&self) -> bool {
        !self.active.is_empty()
    }

    pub(super) fn status(&self) -> Option<String> {
        let total = self.active.len();
        if total > 1 {
            Some(format!("{total} transfers in progress"))
        } else {
            self.active.values().next().cloned()
        }
    }

    fn permits(&self) -> Arc<Semaphore> {
        self.permits.clone()
    }
}

fn label(verb: &str, name: &str, count: usize) -> String {
    if count == 1 {
        let name = name.replace(char::is_control, " ");
        format!("{verb} {name}…")
    } else {
        format!("{verb} {count} items…")
    }
}

impl Tree {
    pub(super) fn hold_menu(&mut self, menu: &Entity<PopupMenu>, cx: &mut Context<Self>) {
        let id = self.transfers.hold_selection();
        cx.subscribe(menu, move |tree, _, _: &DismissEvent, cx| {
            tree.release_selection(id, cx)
        })
        .detach();
        cx.observe_release(menu, move |tree, _, cx| tree.release_selection(id, cx))
            .detach();
    }

    pub(super) fn release_selection(&mut self, id: Id, cx: &mut Context<Self>) {
        if self.transfers.release_selection(id) {
            self.refresh(cx);
        }
    }

    pub(super) fn refresh_after_upload(&mut self, cx: &mut Context<Self>) {
        if self.transfers.refresh_after_upload() {
            self.refresh(cx);
        }
    }

    pub(super) fn start_transfer(
        &mut self,
        verb: &str,
        name: &str,
        count: usize,
        cx: &mut Context<Self>,
    ) -> Option<(Id, Arc<Semaphore>)> {
        if self.busy || self.form.is_some() {
            self.transfer_failed("Finish the current file change and try again.", cx);
            return None;
        }
        self.saved = None;
        self.message = None;
        let id = self.transfers.start(label(verb, name, count));
        cx.notify();
        Some((id, self.transfers.permits()))
    }

    pub(super) fn transfer_failed(&mut self, message: impl Into<String>, cx: &mut Context<Self>) {
        self.transfers.error = Some(message.into());
        cx.notify();
    }

    pub(super) fn wait_for_transfers(&mut self, cx: &mut Context<Self>) -> bool {
        if self.transfers.running() {
            self.message = Some("Wait for transfers to finish before changing files.".into());
            cx.notify();
            true
        } else {
            false
        }
    }
}
