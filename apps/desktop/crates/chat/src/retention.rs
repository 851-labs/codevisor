use std::{
    cell::RefCell,
    collections::HashMap,
    rc::{Rc, Weak},
};

use desktop_core::ConnectionId;
use gpui::{App, Context, Entity, Global};

use crate::{ChatEvent, ChatPane, ComposerDraft, action::SessionApi, attachments::Chip};

pub fn clear_retained_drafts(
    profile: &std::path::Path,
    cx: &mut App,
) -> impl Future<Output = bool> + use<> {
    cx.default_global::<Drafts>().clear();
    crate::model_picker::ModelPreferences::reset(profile, cx)
}

#[derive(Clone, Eq, PartialEq, Hash)]
pub(crate) struct SessionKey {
    client: ConnectionId,
    path: String,
}

impl SessionKey {
    pub fn new(api: &SessionApi) -> Self {
        Self {
            client: api.client.connection_id(),
            path: api.path.clone(),
        }
    }
}

pub(crate) struct Retained {
    pub draft: ComposerDraft,
    pub files: Vec<Entity<Chip>>,
}

type Entries = RefCell<HashMap<SessionKey, Retained>>;

#[derive(Default)]
struct Drafts(Rc<Entries>);
impl Global for Drafts {}

impl Drafts {
    fn clear(&mut self) {
        *self = Self::default();
    }

    fn open(&self, key: SessionKey) -> Retention {
        Retention {
            key,
            entries: Rc::downgrade(&self.0),
        }
    }
}

pub(crate) struct Retention {
    key: SessionKey,
    entries: Weak<Entries>,
}

impl Retention {
    pub fn new(api: &SessionApi, cx: &mut App) -> Self {
        cx.default_global::<Drafts>().open(SessionKey::new(api))
    }

    pub fn take(&self) -> Option<Retained> {
        self.entries.upgrade()?.borrow_mut().remove(&self.key)
    }

    pub fn save(&self, draft: ComposerDraft, files: Vec<Entity<Chip>>) {
        let Some(entries) = self.entries.upgrade() else {
            return;
        };
        let mut entries = entries.borrow_mut();
        if draft.is_empty() && files.is_empty() {
            entries.remove(&self.key);
        } else {
            entries.insert(self.key.clone(), Retained { draft, files });
        }
    }

    pub fn emit(&self, event: ChatEvent, cx: &mut Context<ChatPane>) {
        if self.entries.strong_count() != 0 {
            cx.emit(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;
    use serde_json::json;

    fn draft() -> ComposerDraft {
        serde_json::from_value(json!({"prompt":"unfinished"})).unwrap()
    }

    #[test]
    fn only_clones_of_the_same_connection_and_session_share_retained_content() {
        let url = "http://127.0.0.1:1234";
        let client = Client::new(url, Some("fixture-one".into())).unwrap();
        let store = Drafts::default();
        let key = |client, id| SessionKey::new(&SessionApi::new(client, id));
        store
            .open(key(client.clone(), "chat"))
            .save(draft(), Vec::new());
        for other in [
            Client::new(url, Some("fixture-two".into())).unwrap(),
            Client::new(url, None).unwrap(),
            Client::remote(url, "fixture-relay".into()).unwrap(),
            Client::new("https://other.invalid", None).unwrap(),
        ] {
            assert!(store.open(key(other, "chat")).take().is_none());
        }
        assert!(store.open(key(client.clone(), "another")).take().is_none());
        let reopened = store.open(key(client, "chat"));
        assert_eq!(reopened.take().unwrap().draft, draft());
        assert!(reopened.take().is_none());
    }

    #[test]
    fn reset_drops_closed_drafts_and_revokes_open_panes_even_after_reopening() {
        let client = Client::new("https://example.invalid", None).unwrap();
        let mut store = Drafts::default();
        let key = SessionKey::new(&SessionApi::new(client, "chat"));
        let old = store.open(key.clone());
        old.save(draft(), Vec::new());
        store.clear();
        let new = store.open(key);
        assert!(new.take().is_none());
        old.save(draft(), Vec::new());
        assert!(new.take().is_none());
        new.save(draft(), Vec::new());
        old.save(ComposerDraft::default(), Vec::new());
        assert_eq!(new.take().unwrap().draft, draft());
    }
}
