use super::Drafts;
mod legacy;
use crate::profile::{Preferences, sidebar::Owner};

pub(crate) fn chat_storage(scope: &str) -> String {
    if scope.starts_with("\0runner\0") {
        scope.to_owned()
    } else {
        format!("\0chat\0{scope}")
    }
}

impl Owner {
    pub(crate) fn chat_storage(&self) -> String {
        chat_storage(&self.pending_scope())
    }
}

impl Drafts {
    pub(crate) fn adopt_chats(&self, owner: &Owner, instance: Option<&str>, prefs: &Preferences) {
        let Some(instance) = instance.filter(|id| !id.is_empty()) else {
            return;
        };
        let prior = owner.draft_key();
        let scope = owner.pending_scope();
        let target = chat_storage(&scope);
        if prior == target {
            return;
        }
        let known = owner.can_adopt_chats(prefs);
        self.pending.send_if_modified(|state| {
            if state.generation != self.generation {
                return false;
            }
            let current = state.data.get(&target);
            let move_chats = known
                && current.is_none_or(|machine| {
                    machine.chats.is_empty()
                        && machine.panes.is_empty()
                        && machine.outboxes.is_empty()
                });
            let move_home = known && current.is_none_or(|machine| machine.home.is_none());
            let move_pending = current.is_none_or(|machine| !machine.pending.contains_key(&scope));
            let Some(old) = state.data.get_mut(&prior) else {
                return false;
            };
            let pending = move_pending.then(|| old.pending.remove(&scope)).flatten();
            let home = move_home.then(|| old.home.take()).flatten();
            let outgoing = move_chats.then(|| old.outboxes.remove(instance)).flatten();
            let records = move_chats && (!old.chats.is_empty() || !old.panes.is_empty());
            if !records && outgoing.is_none() && home.is_none() && pending.is_none() {
                return false;
            }
            let content = records.then(|| {
                (
                    std::mem::take(&mut old.chats),
                    std::mem::take(&mut old.panes),
                )
            });
            let current = state.data.entry(target).or_default();
            if let Some((chats, panes)) = content {
                current.chats = chats;
                current.panes = panes;
            }
            if let Some(home) = home {
                current.home = Some(home);
            }
            if let Some(entries) = outgoing {
                current.outboxes.insert(instance.to_owned(), entries);
            }
            if let Some(entries) = pending {
                current.pending.insert(scope, entries);
            }
            state.revision += 1;
            state.flush = true;
            true
        });
    }
}

#[cfg(test)]
mod tests;
