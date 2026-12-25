use super::{Drafts, LaunchDraft, MachineDrafts, Pending};
use crate::launch::PendingSnapshot;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Submission {
    pub(super) id: Uuid,
    pub(super) draft: LaunchDraft,
}

impl Drafts {
    pub(crate) fn begin_pending(
        &self,
        storage: &str,
        scope: &str,
        id: Uuid,
        draft: &LaunchDraft,
    ) -> bool {
        self.change_pending(storage, true, |machine| {
            if machine
                .pending
                .get(scope)
                .is_some_and(|slots| slots.iter().any(|slot| slot.id == id))
            {
                return false;
            }
            let Some(draft) = machine.home.take_if(|home| *home == *draft) else {
                return false;
            };
            machine
                .pending
                .entry(scope.to_owned())
                .or_default()
                .push(Submission { id, draft });
            true
        })
    }

    pub(crate) fn pending_snapshots(
        &self,
        storage: &str,
        scope: &str,
    ) -> Vec<(Uuid, PendingSnapshot)> {
        self.pending
            .borrow()
            .submissions(self.generation, storage, scope)
            .iter()
            .rev()
            .map(|slot| (slot.id, slot.draft.pending_snapshot()))
            .collect()
    }

    #[cfg(test)]
    pub(crate) fn pending_ids(&self, storage: &str, scope: &str) -> Vec<Uuid> {
        self.pending_snapshots(storage, scope)
            .into_iter()
            .map(|(id, _)| id)
            .collect()
    }

    pub(crate) fn pending_launch(
        &self,
        storage: &str,
        scope: &str,
        id: Uuid,
    ) -> Option<LaunchDraft> {
        self.read_submission(storage, scope, id, LaunchDraft::clone)
    }

    pub(crate) fn pending_snapshot(
        &self,
        storage: &str,
        scope: &str,
        id: Uuid,
    ) -> Option<PendingSnapshot> {
        self.read_submission(storage, scope, id, LaunchDraft::pending_snapshot)
    }

    fn read_submission<T>(
        &self,
        storage: &str,
        scope: &str,
        id: Uuid,
        read: fn(&LaunchDraft) -> T,
    ) -> Option<T> {
        self.pending
            .borrow()
            .submissions(self.generation, storage, scope)
            .iter()
            .find(|slot| slot.id == id)
            .map(|slot| read(&slot.draft))
    }

    pub(crate) fn save_pending(
        &self,
        storage: &str,
        scope: &str,
        id: Uuid,
        draft: Option<LaunchDraft>,
    ) -> bool {
        let mut found = false;
        self.change_pending(storage, draft.is_none(), |machine| {
            let Some(slots) = machine.pending.get_mut(scope) else {
                return false;
            };
            let Some(index) = slots.iter().position(|slot| slot.id == id) else {
                return false;
            };
            found = true;
            if let Some(draft) = draft {
                if slots[index].draft == draft {
                    return false;
                }
                slots[index].draft = draft;
            } else {
                slots.remove(index);
                if slots.is_empty() {
                    machine.pending.remove(scope);
                }
            }
            true
        });
        found
    }

    fn change_pending(
        &self,
        storage: &str,
        flush: bool,
        change: impl FnOnce(&mut MachineDrafts) -> bool,
    ) -> bool {
        self.pending.send_if_modified(|pending| {
            if pending.generation != self.generation {
                return false;
            }
            let Some(machine) = pending.data.get_mut(storage) else {
                return false;
            };
            if !change(machine) {
                return false;
            }
            pending.revision += 1;
            pending.flush = flush;
            true
        })
    }
}

impl Pending {
    fn submissions(&self, generation: u64, storage: &str, scope: &str) -> &[Submission] {
        if self.generation != generation {
            return &[];
        }
        self.data
            .get(storage)
            .and_then(|machine| machine.pending.get(scope))
            .map(Vec::as_slice)
            .unwrap_or_default()
    }
}
