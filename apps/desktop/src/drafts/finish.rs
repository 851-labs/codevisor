use super::{Drafts, LaunchDraft, MachineDrafts};
use desktop_chat::{ComposerDraft, OutboxSnapshot};
use uuid::Uuid;

pub(crate) enum LaunchSource<'a> {
    Pending(&'a str, Uuid),
    Side(&'a str),
}

pub(crate) struct CompletedLaunch<'a> {
    pub source: LaunchSource<'a>,
    pub from: &'a str,
    pub expected: &'a LaunchDraft,
    pub destination: &'a str,
    pub session: &'a str,
    pub composer: ComposerDraft,
    pub queued: Option<(&'a str, &'a OutboxSnapshot)>,
}

impl LaunchSource<'_> {
    fn remove(&self, machine: &mut MachineDrafts, expected: &LaunchDraft) -> bool {
        match *self {
            Self::Pending(scope, id) => {
                let Some(slots) = machine.pending.get_mut(scope) else {
                    return false;
                };
                let Some(i) = slots
                    .iter()
                    .position(|s| s.id == id && s.draft == *expected)
                else {
                    return false;
                };
                slots.remove(i);
                if slots.is_empty() {
                    machine.pending.remove(scope);
                }
                true
            }
            Self::Side(pane) => {
                if machine.panes.get(pane) != Some(expected) {
                    return false;
                }
                machine.panes.remove(pane);
                true
            }
        }
    }
}

impl Drafts {
    pub(crate) fn complete(&self, launch: CompletedLaunch<'_>) -> bool {
        let CompletedLaunch {
            source,
            from,
            expected,
            destination,
            session,
            composer,
            queued,
        } = launch;
        self.pending.send_if_modified(|state| {
            if state.generation != self.generation
                || destination.is_empty()
                || !expected.is_reserved_for(session)
                || queued.is_some_and(|(id, snapshot)| id.trim().is_empty() || snapshot.is_empty())
            {
                return false;
            }
            if let Some(prior) = state.data.get(destination)
                && ((composer.needs_handoff() && prior.chats.contains_key(session))
                    || queued.is_some_and(|(id, _)| {
                        prior
                            .outboxes
                            .get(id)
                            .is_some_and(|sessions| sessions.contains_key(session))
                    }))
            {
                return false;
            }
            let Some(owner) = state.data.get_mut(from) else {
                return false;
            };
            if !source.remove(owner, expected) {
                return false;
            }
            let target = state.data.entry(destination.to_owned()).or_default();
            if composer.needs_handoff() {
                target.chats.insert(session.to_owned(), composer);
            }
            if let Some((instance, snapshot)) = queued {
                target
                    .outboxes
                    .entry(instance.to_owned())
                    .or_default()
                    .insert(session.to_owned(), snapshot.clone());
            }
            state.revision += 1;
            state.flush = true;
            true
        })
    }
}

#[cfg(test)]
mod tests;
