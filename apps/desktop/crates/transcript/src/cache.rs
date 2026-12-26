mod reading;
mod saved;
mod snapshot;
#[cfg(test)]
mod tests;

use crate::{BotState, TranscriptPane};
use desktop_core::{Client, ConnectionId, ServerError};
use gpui::{App, Context, Global};
pub(crate) use reading::{Display, Jump};
use reqwest::StatusCode;
pub use saved::PreviewStorage;
pub(crate) use snapshot::Message;
pub use snapshot::Snapshot;
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    rc::{Rc, Weak},
    sync::Arc,
};

const MAX_SESSIONS: usize = 16;
const MAX_SESSION_BYTES: usize = 256;

pub fn register_verified_connection<T: 'static>(
    client: &Client,
    storage: Option<Rc<dyn PreviewStorage>>,
    cx: &mut Context<T>,
) {
    if client.is_runner() {
        return;
    }
    let id = client.connection_id();
    let owner = cx
        .default_global::<Connections>()
        .register_with_storage(id, storage);
    cx.on_release(move |_, cx| {
        if owner.strong_count() != 0 {
            retire_transcripts(Some(id), cx);
        }
    })
    .detach();
}

pub fn save_connection_previews(connection: ConnectionId, cx: &App) {
    if let Some(recent) = cx
        .try_global::<Connections>()
        .and_then(|store| store.0.get(&connection))
        && let Some(storage) = &recent.storage
    {
        for entry in recent.entries.iter().rev() {
            if let Some(snapshot) = entry.latest.borrow().clone() {
                storage.save(&entry.session, entry.kind, snapshot);
            }
        }
    }
}

pub fn clear_connection_previews(connection: ConnectionId, cx: &mut App) {
    if let Some(recent) = cx.default_global::<Connections>().0.get_mut(&connection) {
        recent.entries.clear();
        recent.storage = None;
    }
}

pub fn clear_transcript_previews(cx: &mut App) {
    cx.default_global::<Connections>().clear_previews();
}

pub fn retire_transcripts(connection: Option<ConnectionId>, cx: &mut App) {
    cx.default_global::<Connections>().retire(connection);
}

pub(crate) enum Revocation {
    Connection,
    Chat,
}

pub(crate) fn revocation(error: &anyhow::Error) -> Option<Revocation> {
    let status = error.downcast_ref::<ServerError>().map(|e| e.status);
    if desktop_core::sync::is_identity_mismatch(error) || status == Some(StatusCode::UNAUTHORIZED) {
        return Some(Revocation::Connection);
    }
    if error.is::<crate::api::SessionMismatch>()
        || matches!(
            status,
            Some(StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::GONE)
        )
    {
        return Some(Revocation::Chat);
    }
    None
}

#[derive(Default)]
struct Connections(HashMap<ConnectionId, Recent>);

impl Global for Connections {}

impl Connections {
    #[cfg(test)]
    fn register(&mut self, id: ConnectionId) -> Weak<ConnectionId> {
        self.register_with_storage(id, None)
    }

    fn register_with_storage(
        &mut self,
        id: ConnectionId,
        storage: Option<Rc<dyn PreviewStorage>>,
    ) -> Weak<ConnectionId> {
        let owner = Rc::new(id);
        let weak = Rc::downgrade(&owner);
        self.0.insert(
            id,
            Recent {
                owner,
                storage,
                entries: VecDeque::new(),
            },
        );
        weak
    }

    fn clear_previews(&mut self) {
        for recent in self.0.values_mut() {
            recent.entries.clear();
        }
    }

    fn retire(&mut self, connection: Option<ConnectionId>) {
        match connection {
            Some(id) => {
                self.0.remove(&id);
            }
            None => self.0.clear(),
        }
    }

    fn session(&self, client: &Client, id: &str) -> Option<SessionCache> {
        if client.is_runner()
            || id.len() > MAX_SESSION_BYTES
            || id.trim() != id
            || !crate::media::valid_id(id)
        {
            return None;
        }
        Some(SessionCache {
            owner: Rc::downgrade(&self.0.get(&client.connection_id())?.owner),
            session: id.into(),
            entry: None,
            display: None,
            reader: Default::default(),
        })
    }
}

struct Recent {
    owner: Rc<ConnectionId>,
    storage: Option<Rc<dyn PreviewStorage>>,
    entries: VecDeque<Rc<Entry>>,
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Kind {
    Chat,
    Archive,
    Bot,
}

struct Entry {
    session: Rc<str>,
    kind: Kind,
    latest: RefCell<Option<Arc<Snapshot>>>,
    storage: Option<Rc<dyn PreviewStorage>>,
    place: RefCell<reading::Saved>,
}

impl Recent {
    fn take(&mut self, session: &str) -> Option<Rc<Entry>> {
        let index = self
            .entries
            .iter()
            .position(|entry| &*entry.session == session)?;
        self.entries.remove(index)
    }

    fn open(&mut self, session: Rc<str>, kind: Kind) -> Rc<Entry> {
        let entry = self
            .take(&session)
            .filter(|entry| {
                if entry.kind == kind {
                    true
                } else {
                    if let Some(storage) = &entry.storage {
                        storage.forget(Some(&entry.session));
                    }
                    false
                }
            })
            .unwrap_or_else(|| {
                Rc::new(Entry {
                    session,
                    kind,
                    storage: self.storage.clone(),
                    latest: RefCell::default(),
                    place: RefCell::default(),
                })
            });
        self.entries.push_front(entry.clone());
        self.entries.truncate(MAX_SESSIONS);
        entry
    }
}

pub(crate) struct SessionCache {
    owner: Weak<ConnectionId>,
    session: Rc<str>,
    entry: Option<Weak<Entry>>,
    display: Option<Display>,
    reader: reading::Reader,
}

impl SessionCache {
    fn revoke_archived(cache: &mut Option<Self>, state: BotState, store: &mut Connections) -> bool {
        if state == BotState::Archived
            && let Some(cache) = cache.take()
        {
            cache.forget(Revocation::Chat, store);
            return true;
        }
        false
    }

    pub fn pending(client: &Client, id: &str, cx: &mut Context<TranscriptPane>) -> Option<Self> {
        let cache = cx.try_global::<Connections>()?.session(client, id)?;
        cx.observe_global::<Connections>(|pane, cx| {
            if let Some(cache) = &mut pane.cache
                && cache.retired()
            {
                if cache.display.take().is_some() {
                    cx.notify();
                }
                if cache.owner.strong_count() == 0 {
                    pane.cache = None;
                }
            }
        })
        .detach();
        Some(cache)
    }

    fn retired(&self) -> bool {
        self.owner.strong_count() == 0
            || self
                .entry
                .as_ref()
                .is_some_and(|entry| entry.strong_count() == 0)
    }

    fn restore(&mut self, store: &mut Connections, kind: Kind) {
        let Some(owner) = self.owner.upgrade() else {
            return;
        };
        let Some(recent) = store.0.get_mut(owner.as_ref()) else {
            return;
        };
        let entry = recent.open(self.session.clone(), kind);
        self.entry = Some(Rc::downgrade(&entry));
        self.reader.open(&entry);
        let Some(snapshot) = entry.latest.borrow().clone() else {
            return;
        };
        if snapshot.messages.is_empty() {
            return;
        }
        self.display = Some(self.reader.preview(snapshot));
    }

    pub fn display(&self) -> Option<&Display> {
        self.entry.as_ref()?.upgrade()?;
        self.display.as_ref()
    }

    pub fn record(&mut self, snapshot: Snapshot) {
        self.finish_preview();
        if let Some(entry) = self.entry.as_ref().and_then(Weak::upgrade) {
            let mut latest = entry.latest.borrow_mut();
            if latest
                .as_ref()
                .is_none_or(|old| old.cursor <= snapshot.cursor)
            {
                let snapshot = Arc::new(snapshot);
                if let Some(storage) = &entry.storage {
                    storage.save(&entry.session, entry.kind, snapshot.clone());
                }
                *latest = Some(snapshot);
            }
        }
    }

    fn forget(self, scope: Revocation, store: &mut Connections) {
        let Some(owner) = self.owner.upgrade() else {
            return;
        };
        if matches!(scope, Revocation::Connection) {
            if let Some(storage) = store.0.get(owner.as_ref()).and_then(|r| r.storage.as_ref()) {
                storage.forget(None);
            }
            store.retire(Some(*owner));
        } else if let Some(recent) = store.0.get_mut(owner.as_ref()) {
            if let Some(storage) = &recent.storage {
                storage.forget(Some(&self.session));
            }
            recent.take(&self.session);
        }
    }
}

impl TranscriptPane {
    pub(crate) fn update_bot_cache(&mut self, state: BotState, cx: &mut App) -> bool {
        SessionCache::revoke_archived(&mut self.cache, state, cx.default_global::<Connections>())
    }

    pub fn archived(
        client: Client,
        session_id: String,
        window: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pane = Self::new_pending(client, session_id, window, cx);
        let capture = pane.open_snapshot_cache(Kind::Archive, cx);
        let source = crate::feed::Source::Chat { capture };
        pane.feed = Some(source.subscribe(&pane.client, &pane.session_id, cx));
        pane
    }

    pub(crate) fn cached_display(&self) -> Option<&Display> {
        if self.ready || !self.rows.is_empty() {
            return None;
        }
        self.cache.as_ref()?.display()
    }

    pub(crate) fn open_snapshot_cache(&mut self, kind: Kind, cx: &mut Context<Self>) -> bool {
        let Some(cache) = &mut self.cache else {
            return false;
        };
        cache.restore(cx.global_mut::<Connections>(), kind);
        cache.load_saved(cx);
        cache.entry.is_some()
    }

    pub(crate) fn forget_snapshot(&mut self, scope: Revocation, cx: &mut App) {
        if let Some(cache) = self.cache.take() {
            cache.forget(scope, cx.global_mut::<Connections>());
        }
    }
}
