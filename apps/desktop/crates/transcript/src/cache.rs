mod snapshot;
#[cfg(test)]
mod tests;

use crate::TranscriptPane;
use desktop_core::{Client, ConnectionId, ServerError};
use gpui::{App, Context, FollowMode, Global, ListAlignment, ListState, px};
use reqwest::StatusCode;
pub(crate) use snapshot::{Message, Snapshot};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    rc::{Rc, Weak},
};

const MAX_SESSIONS: usize = 16;
const MAX_SESSION_BYTES: usize = 256;

pub fn register_verified_connection<T: 'static>(client: &Client, cx: &mut Context<T>) {
    if client.is_runner() {
        return;
    }
    let id = client.connection_id();
    let owner = cx.default_global::<Connections>().register(id);
    cx.on_release(move |_, cx| {
        if owner.strong_count() != 0 {
            retire_transcripts(Some(id), cx);
        }
    })
    .detach();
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
    fn register(&mut self, id: ConnectionId) -> Weak<ConnectionId> {
        let owner = Rc::new(id);
        let weak = Rc::downgrade(&owner);
        self.0.insert(
            id,
            Recent {
                owner,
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
        })
    }
}

struct Recent {
    owner: Rc<ConnectionId>,
    entries: VecDeque<Rc<Entry>>,
}

struct Entry {
    session: Rc<str>,
    latest: RefCell<Option<Rc<Snapshot>>>,
}

impl Recent {
    fn take(&mut self, session: &str) -> Option<Rc<Entry>> {
        let index = self
            .entries
            .iter()
            .position(|entry| &*entry.session == session)?;
        self.entries.remove(index)
    }

    fn open(&mut self, session: Rc<str>) -> Rc<Entry> {
        let entry = self.take(&session).unwrap_or_else(|| {
            Rc::new(Entry {
                session,
                latest: RefCell::default(),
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
}

pub(crate) struct Display {
    pub snapshot: Rc<Snapshot>,
    pub list: ListState,
}

impl SessionCache {
    pub fn pending(client: &Client, id: &str, cx: &mut Context<TranscriptPane>) -> Option<Self> {
        let cache = cx.try_global::<Connections>()?.session(client, id)?;
        cx.observe_global::<Connections>(|pane, cx| {
            if let Some(cache) = pane.cache.take_if(|cache| cache.retired())
                && cache.display.is_some()
            {
                cx.notify();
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

    fn restore(&mut self, store: &mut Connections) {
        let Some(owner) = self.owner.upgrade() else {
            return;
        };
        let Some(recent) = store.0.get_mut(owner.as_ref()) else {
            return;
        };
        let entry = recent.open(self.session.clone());
        self.entry = Some(Rc::downgrade(&entry));
        let Some(snapshot) = entry.latest.borrow().clone() else {
            return;
        };
        if snapshot.messages.is_empty() {
            return;
        }
        let list = ListState::new(snapshot.messages.len(), ListAlignment::Top, px(320.));
        list.set_follow_mode(FollowMode::Tail);
        self.display = Some(Display { snapshot, list });
    }

    pub fn display(&self) -> Option<&Display> {
        self.entry.as_ref()?.upgrade()?;
        self.display.as_ref()
    }

    pub fn record(&mut self, snapshot: Snapshot) {
        self.display = None;
        if let Some(entry) = self.entry.as_ref().and_then(Weak::upgrade) {
            let mut latest = entry.latest.borrow_mut();
            if latest
                .as_ref()
                .is_none_or(|old| old.cursor <= snapshot.cursor)
            {
                *latest = Some(Rc::new(snapshot));
            }
        }
    }

    fn forget(self, scope: Revocation, store: &mut Connections) {
        let Some(owner) = self.owner.upgrade() else {
            return;
        };
        if matches!(scope, Revocation::Connection) {
            store.retire(Some(*owner));
        } else if !self.retired()
            && let Some(recent) = store.0.get_mut(owner.as_ref())
        {
            recent.take(&self.session);
        }
    }
}

impl TranscriptPane {
    pub(crate) fn cached_display(&self) -> Option<&Display> {
        if self.ready || !self.rows.is_empty() {
            return None;
        }
        self.cache.as_ref()?.display()
    }

    pub(crate) fn open_snapshot_cache(&mut self, cx: &mut App) -> bool {
        let Some(cache) = &mut self.cache else {
            return false;
        };
        cache.restore(cx.global_mut::<Connections>());
        cache.entry.is_some()
    }

    pub(crate) fn forget_snapshot(&mut self, scope: Revocation, cx: &mut App) {
        if let Some(cache) = self.cache.take() {
            cache.forget(scope, cx.global_mut::<Connections>());
        }
    }
}
