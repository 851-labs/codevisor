use super::{Drafts, Owner};
use crate::launch::LaunchDraft;

pub(crate) struct Recovery {
    key: String,
    prior: String,
    draft: LaunchDraft,
    current: Option<LaunchDraft>,
}

fn recoverable(draft: &LaunchDraft) -> bool {
    (!draft.text.is_empty() || !draft.files.is_empty()) && draft.pending_session().is_none()
}

impl Drafts {
    pub(crate) fn has_legacy_home(&self, server: &str) -> bool {
        let state = self.pending.borrow();
        self.generation == state.generation
            && state
                .data
                .get(server)
                .and_then(|entry| entry.home.as_ref())
                .is_some_and(recoverable)
    }

    pub(crate) fn legacy_home(&self, owner: &Owner) -> Option<Recovery> {
        let prior = owner.draft_key();
        let key = owner.chat_storage();
        if key == prior || prior != owner.server {
            return None;
        }
        let draft = self.launcher(&prior, None).filter(recoverable)?;
        let current = self.launcher(&key, None);
        if current.as_ref().is_some_and(|value| {
            !value.text.is_empty() || !value.files.is_empty() || value.pending_session().is_some()
        }) {
            return None;
        }
        Some(Recovery {
            key,
            prior,
            draft,
            current,
        })
    }

    pub(crate) fn recover_home(&self, owner: &Owner, request: Recovery) -> bool {
        if owner.chat_storage() != request.key || owner.draft_key() != request.prior {
            return false;
        }
        self.pending.send_if_modified(|state| {
            if self.generation != state.generation
                || state
                    .data
                    .get(&request.key)
                    .and_then(|entry| entry.home.as_ref())
                    != request.current.as_ref()
            {
                return false;
            }
            let Some(old) = state.data.get_mut(&request.prior) else {
                return false;
            };
            let Some(draft) = old.home.take_if(|draft| *draft == request.draft) else {
                return false;
            };
            state.data.entry(request.key).or_default().home = Some(draft);
            state.flush = true;
            state.revision += 1;
            true
        })
    }
}
