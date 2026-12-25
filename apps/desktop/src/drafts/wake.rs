use super::Drafts;
use crate::profile::sidebar::Owner;
use anyhow::{Result, anyhow, ensure};
use desktop_chat::{ComposerDraft, WakeMessage};

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct SuspendedChat {
    storage: String,
    machine: String,
    instance: String,
    session: String,
    pub runner: bool,
}

impl SuspendedChat {
    pub fn new(owner: &Owner, instance: String, session: &str) -> Option<Self> {
        let storage = owner.chat_storage();
        let machine = owner.draft_key();
        let runner = match owner.runner_sandbox() {
            Some(id) if owner.device()? == owner.server && instance == format!("runner/{id}") => {
                true
            }
            None if owner.instance()? == instance => false,
            _ => return None,
        };
        (owner.device().is_some()
            && !instance.trim().is_empty()
            && !session.trim().is_empty()
            && !machine.trim().is_empty())
        .then(|| Self {
            storage,
            machine,
            instance,
            session: session.into(),
            runner,
        })
    }

    pub fn draft(&self, drafts: &Drafts) -> ComposerDraft {
        drafts
            .chat(&self.storage, &self.session)
            .unwrap_or_default()
    }

    pub fn save(&self, drafts: &Drafts, previous: &ComposerDraft, current: &ComposerDraft) -> bool {
        if self.draft(drafts) != *previous
            || current.wake_text(self.runner).is_none()
            || previous.wake_text(self.runner).is_none()
        {
            return false;
        }
        drafts.save_chat(&self.storage, &self.session, current);
        self.draft(drafts) == *current
    }

    pub fn queue(&self, drafts: &Drafts, expected: &ComposerDraft) -> Result<WakeMessage> {
        let changed = || anyhow!("The saved draft changed. Reopen the chat to review it.");
        let mut queued = None;
        drafts.pending.send_if_modified(|state| {
            if state.generation != drafts.generation {
                return false;
            }
            let Some(data) = state.data.get_mut(&self.storage) else {
                return false;
            };
            if data.chats.get(&self.session) != Some(expected) {
                return false;
            }
            let mut snapshot = data
                .outboxes
                .get(&self.instance)
                .and_then(|sessions| sessions.get(&self.session))
                .cloned()
                .unwrap_or_default();
            let result = snapshot.queue_wake(&self.machine, &self.session, expected, self.runner);
            let saved = result.is_ok();
            queued = Some(result);
            if !saved {
                return false;
            }
            data.outboxes
                .entry(self.instance.clone())
                .or_default()
                .insert(self.session.clone(), snapshot);
            data.chats.remove(&self.session);
            state.revision += 1;
            state.flush = true;
            true
        });
        let item = queued.ok_or_else(changed)??;
        ensure!(self.contains(drafts, &item), changed());
        Ok(item)
    }

    pub fn withdraw(&self, drafts: &Drafts, message: &WakeMessage) -> bool {
        drafts.pending.send_if_modified(|state| {
            if state.generation != drafts.generation {
                return false;
            }
            let Some(data) = state.data.get_mut(&self.storage) else {
                return false;
            };
            let Some(chats) = data.outboxes.get_mut(&self.instance) else {
                return false;
            };
            let Some(snapshot) = chats.get_mut(&self.session) else {
                return false;
            };
            if !message.withdraw(snapshot) {
                return false;
            }
            if snapshot.is_empty() {
                chats.remove(&self.session);
                if chats.is_empty() {
                    data.outboxes.remove(&self.instance);
                }
            }
            state.revision += 1;
            state.flush = true;
            true
        })
    }

    pub fn contains(&self, drafts: &Drafts, message: &WakeMessage) -> bool {
        let pending = drafts.pending.borrow();
        pending.generation == drafts.generation
            && pending
                .data
                .get(&self.storage)
                .and_then(|data| data.outboxes.get(&self.instance))
                .and_then(|outboxes| outboxes.get(&self.session))
                .is_some_and(|snapshot| message.pending(snapshot))
    }
}

#[cfg(test)]
mod tests;
