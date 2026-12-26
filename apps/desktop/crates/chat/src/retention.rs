use std::{
    cell::RefCell,
    collections::{HashMap, HashSet, VecDeque},
    rc::{Rc, Weak},
};

use desktop_core::ConnectionId;
use gpui::{App, Context, Entity, Global};

use crate::{
    BotState, ChatEvent, ChatPane, ComposerDraft,
    action::SessionApi,
    attachments::Chip,
    draft::{PendingQuotes, SuspendedEdit},
    question::Draft,
    submission::Busy,
};

pub fn clear_retained_drafts(
    profile: &std::path::Path,
    cx: &mut App,
) -> impl Future<Output = bool> + use<> {
    crate::reset_outboxes(cx);
    crate::model_picker::ModelPreferences::reset(profile, cx)
}

pub(crate) fn retire(connection: Option<ConnectionId>, cx: &mut App) {
    cx.default_global::<Drafts>().retire(connection);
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

    pub fn connection(&self) -> ConnectionId {
        self.client
    }
}

#[derive(Default)]
pub(crate) struct Retained {
    pub draft: ComposerDraft,
    pub files: Vec<Entity<Chip>>,
    pub pending_quotes: PendingQuotes,
    pub edit: Option<SuspendedEdit>,
}

const SAVED_QUESTIONS: usize = 32;

#[derive(Default)]
struct Entries {
    drafts: HashMap<SessionKey, Retained>,
    expanded: HashSet<SessionKey>,
    questions: VecDeque<(SessionKey, Draft)>,
}

#[derive(Default)]
struct Drafts(HashMap<ConnectionId, Rc<RefCell<Entries>>>);
impl Global for Drafts {}

impl Drafts {
    fn retire(&mut self, connection: Option<ConnectionId>) {
        if let Some(connection) = connection {
            self.0.remove(&connection);
        } else {
            self.0.clear();
        }
    }

    fn open(&mut self, key: SessionKey) -> Retention {
        let entries = self.0.entry(key.client).or_default();
        Retention {
            key,
            entries: Rc::downgrade(entries),
        }
    }
}

pub(crate) struct Retention {
    key: SessionKey,
    entries: Weak<RefCell<Entries>>,
}

impl Retention {
    pub fn new(api: &SessionApi, cx: &mut App) -> Self {
        cx.default_global::<Drafts>().open(SessionKey::new(api))
    }

    pub fn take(&self) -> Option<Retained> {
        self.entries
            .upgrade()?
            .borrow_mut()
            .drafts
            .remove(&self.key)
    }

    pub fn save(&self, content: Retained) {
        let Some(entries) = self.entries.upgrade() else {
            return;
        };
        let mut entries = entries.borrow_mut();
        if !content.draft.needs_handoff()
            && content.edit.is_none()
            && content.files.is_empty()
            && content.pending_quotes.is_empty()
        {
            entries.drafts.remove(&self.key);
        } else {
            entries.drafts.insert(self.key.clone(), content);
        }
    }

    pub fn progress_expanded(&self) -> bool {
        self.entries
            .upgrade()
            .is_some_and(|entries| entries.borrow().expanded.contains(&self.key))
    }

    pub fn toggle_progress(&self) {
        let Some(entries) = self.entries.upgrade() else {
            return;
        };
        let expanded = &mut entries.borrow_mut().expanded;
        if !expanded.remove(&self.key) {
            expanded.insert(self.key.clone());
        }
    }

    pub fn suspend_question(
        &self,
        question: &mut Option<Draft>,
        state: BotState,
        busy: Option<Busy>,
    ) -> bool {
        let draft = question.take();
        let reset = draft.is_some();
        if state == BotState::Archived || busy == Some(Busy::Answer) {
            self.remember_question(None);
        } else if let Some(draft) = draft {
            self.save_question(draft);
        }
        reset
    }

    pub fn save_question(&self, draft: Draft) {
        self.remember_question(Some(draft));
    }

    fn remember_question(&self, draft: Option<Draft>) {
        let Some(entries) = self.entries.upgrade() else {
            return;
        };
        let questions = &mut entries.borrow_mut().questions;
        questions.retain(|(key, _)| key != &self.key);
        if let Some(draft) = draft.filter(Draft::resumable) {
            questions.push_front((self.key.clone(), draft));
            questions.truncate(SAVED_QUESTIONS);
        }
    }

    pub fn resume_question(&self, draft: &mut Draft) -> bool {
        let Some(entries) = self.entries.upgrade() else {
            return false;
        };
        let questions = &mut entries.borrow_mut().questions;
        if let Some(index) = questions.iter().position(|(key, _)| key == &self.key)
            && let Some((_, saved)) = questions.remove(index)
            && saved.request == draft.request
        {
            *draft = saved;
            draft.info = None;
            return true;
        }
        false
    }

    pub fn active(&self) -> bool {
        self.entries.strong_count() != 0
    }

    pub fn emit(&self, event: ChatEvent, cx: &mut Context<ChatPane>) {
        if self.active() {
            cx.emit(event);
        }
    }
}

#[cfg(test)]
mod conversation_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;
    use serde_json::json;

    fn draft() -> ComposerDraft {
        serde_json::from_value(json!({"prompt":"unfinished"})).unwrap()
    }

    fn retained() -> Retained {
        Retained {
            draft: draft(),
            ..Default::default()
        }
    }

    #[test]
    fn a_queue_edit_on_its_own_is_retained_only_for_the_same_live_conversation() {
        let client = Client::new("https://example.invalid", None).unwrap();
        let key = SessionKey::new(&SessionApi::new(client.clone(), "chat"));
        let mut drafts = Drafts::default();
        let open = drafts.open(key.clone());
        let mut state = crate::draft::DraftState::default();
        let mut files = Vec::new();
        state.begin_queue("item".into(), None, &mut files);
        open.save(state.suspend(&mut files, || {
            gpui_component::input::InputContent::new(String::new())
        }));
        let other = drafts.open(SessionKey::new(&SessionApi::new(client, "different")));
        assert!(other.take().is_none());
        let reopened = drafts.open(key.clone());
        let held = reopened.take().unwrap();
        assert!(held.edit.is_some());
        assert!(reopened.take().is_none());
        reopened.save(held);
        drafts.retire(Some(key.connection()));
        assert!(drafts.open(key).take().is_none());
    }

    #[test]
    fn deferred_quote_alone_reopens_once_and_disconnect_invalidates_delayed_callbacks() {
        let client = Client::new("https://example.invalid", None).unwrap();
        let key = SessionKey::new(&SessionApi::new(client.clone(), "chat"));
        let mut store = Drafts::default();
        let first = store.open(key.clone());
        let quote = r#"<codevisor-quote role="assistant" message="one">text</codevisor-quote>"#;
        let mut kept = Retained::default();
        kept.pending_quotes
            .push(quote.into(), crate::BotState::Ordinary);
        first.save(kept);
        let other = store.open(SessionKey::new(&SessionApi::new(client, "other")));
        assert!(other.take().is_none());
        let reopened = store.open(key.clone());
        assert!(reopened.active());
        let mut kept = reopened.take().unwrap();
        assert!(reopened.take().is_none());
        assert_eq!(kept.pending_quotes.take(crate::BotState::Ordinary), [quote]);
        kept.pending_quotes
            .push(quote.into(), crate::BotState::Ordinary);
        store.retire(Some(key.connection()));
        assert!(!reopened.active());
        reopened.save(kept);
        assert!(store.open(key).take().is_none());
    }

    #[test]
    fn only_clones_of_the_same_connection_and_session_share_retained_content() {
        let url = "http://127.0.0.1:1234";
        let client = Client::new(url, Some("fixture-one".into())).unwrap();
        let mut store = Drafts::default();
        let key = |client, id| SessionKey::new(&SessionApi::new(client, id));
        store.open(key(client.clone(), "chat")).save(retained());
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
        old.save(retained());
        store.retire(None);
        let new = store.open(key);
        assert!(new.take().is_none());
        old.save(retained());
        assert!(new.take().is_none());
        new.save(retained());
        old.save(Retained::default());
        assert_eq!(new.take().unwrap().draft, draft());
    }

    #[test]
    fn retiring_one_route_revokes_its_panes_without_dropping_another_servers_drafts() {
        let key = || {
            let client = Client::new("https://example.invalid", None).unwrap();
            SessionKey::new(&SessionApi::new(client, "chat"))
        };
        let mut store = Drafts::default();
        let (first, second) = (key(), key());
        let stale = store.open(first.clone());
        stale.save(retained());
        store.open(second.clone()).save(retained());
        store.retire(Some(first.connection()));
        let reopened = store.open(first);
        stale.save(retained());
        assert!(reopened.take().is_none());
        assert_eq!(store.open(second).take().unwrap().draft, draft());
    }
}
