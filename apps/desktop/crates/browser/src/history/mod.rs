mod disk;

use crate::navigation::Visit;
use async_channel::Sender;
use desktop_core::Client;
use futures::channel::oneshot;
use gpui::{App, AppContext, Context, Entity, EventEmitter, Global, Task};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    io,
    path::{Path, PathBuf},
};

const MAX_HISTORY: usize = 200;
const MAX_URL_BYTES: usize = 16 * 1024;

/// Identifies the desktop profile and the machine, independently of a pane or proxy session.
#[derive(Clone, Hash, Eq, PartialEq)]
pub struct BrowserProfile {
    root: Option<PathBuf>,
    pub(crate) key: String,
}

impl BrowserProfile {
    pub fn new(profile_directory: impl Into<PathBuf>, machine_id: &str) -> Self {
        Self::scoped(Some(profile_directory.into()), "machine", machine_id)
    }

    /// Use the same data directory as the desktop host.
    pub fn for_machine(machine_id: &str) -> Self {
        Self::scoped(default_directory(), "machine", machine_id)
    }

    pub fn for_client(client: &Client) -> Option<Self> {
        if client.is_relayed() {
            return None;
        }
        Some(Self::scoped(
            default_directory(),
            "origin",
            client.base_url(),
        ))
    }

    fn scoped(root: Option<PathBuf>, kind: &str, id: &str) -> Self {
        let mut hash = Sha256::new();
        if let Some(root) = &root {
            hash.update(root.as_os_str().as_encoded_bytes());
        }
        hash.update([0]);
        hash.update(kind);
        hash.update([0]);
        hash.update(id);
        let key = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        Self { root, key }
    }

    pub(crate) fn history(&self, cx: &mut App) -> Entity<History> {
        if let Some(history) = cx.default_global::<Histories>().0.get(self) {
            return history.clone();
        }
        let history = cx.new(|cx| History::open(self, cx));
        cx.default_global::<Histories>()
            .0
            .insert(self.clone(), history.clone());
        history
    }

    /// Dismiss suggestions in every tab for this machine and remove its saved visits.
    pub fn clear_history(&self, cx: &mut App) -> Task<io::Result<()>> {
        if let Some(history) = cx.default_global::<Histories>().0.get(self).cloned() {
            history.update(cx, History::forget);
        }
        let Some(root) = &self.root else {
            return Task::ready(Ok(()));
        };
        let key = self.key.clone();
        clear(root, cx, |reply| disk::Command::Clear(key, reply))
    }

    /// Call after closing the profile's panes on Delete App Data. Includes machines
    /// that haven't been opened since launch. Saved downloads remain on disk.
    pub fn reset_local(profile_directory: &Path, cx: &mut App) -> Task<io::Result<()>> {
        let active: Vec<_> = cx
            .default_global::<Histories>()
            .0
            .iter()
            .filter(|(profile, _)| profile.root.as_deref() == Some(profile_directory))
            .map(|(profile, history)| (profile.key.clone(), history.clone()))
            .collect();
        for (key, history) in active {
            history.update(cx, History::forget);
            crate::downloads::Downloads::reset(&key, cx);
        }
        clear(profile_directory, cx, disk::Command::Reset)
    }
}

fn clear(
    root: &Path,
    cx: &mut App,
    command: impl FnOnce(oneshot::Sender<io::Result<()>>) -> disk::Command,
) -> Task<io::Result<()>> {
    let (tx, rx) = oneshot::channel();
    let _ = writer(root, cx).try_send(command(tx));
    cx.background_spawn(async move {
        rx.await
            .map_err(|_| io::Error::other("History storage unavailable"))?
    })
}

#[derive(Default)]
struct Writers(HashMap<PathBuf, Sender<disk::Command>>);
impl Global for Writers {}

fn writer(root: &Path, cx: &mut App) -> Sender<disk::Command> {
    if let Some(writer) = cx.default_global::<Writers>().0.get(root) {
        return writer.clone();
    }
    let (writer, commands) = async_channel::unbounded();
    cx.background_spawn(disk::run(root.join("browser-history"), commands))
        .detach();
    let shutdown = writer.clone();
    cx.on_app_quit(move |_| {
        let (tx, rx) = oneshot::channel();
        let _ = shutdown.try_send(disk::Command::Flush(tx));
        async move {
            let _ = rx.await;
        }
    })
    .detach();
    cx.default_global::<Writers>()
        .0
        .insert(root.to_owned(), writer.clone());
    writer
}

fn default_directory() -> Option<PathBuf> {
    std::env::var_os("CODEVISOR_DESKTOP_DATA")
        .map(PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|dir| dir.join("Codevisor Rust Alpha")))
}

#[derive(Default)]
struct Histories(HashMap<BrowserProfile, Entity<History>>);
impl Global for Histories {}

#[derive(Default, Clone)]
pub(crate) struct Recent(VecDeque<Visit>);

impl Recent {
    pub fn visits(&self) -> impl Iterator<Item = &Visit> {
        self.0.iter()
    }

    pub fn record(&mut self, visit: Visit) -> bool {
        if visit.url.len() > MAX_URL_BYTES || self.0.front() == Some(&visit) {
            return false;
        }
        self.0.retain(|old| old.url != visit.url);
        self.0.push_front(visit);
        self.0.truncate(MAX_HISTORY);
        true
    }

    fn merge(&mut self, mut older: Recent) {
        for visit in self.0.drain(..).rev() {
            older.record(visit);
        }
        *self = older;
    }
}

pub(crate) struct History {
    pub recent: Recent,
    storage: Option<(String, Sender<disk::Command>)>,
    loading: Option<Task<()>>,
}

pub(crate) enum HistoryEvent {
    Loaded,
    Cleared,
}
impl EventEmitter<HistoryEvent> for History {}

impl History {
    fn open(profile: &BrowserProfile, cx: &mut Context<Self>) -> Self {
        let mut history = Self {
            recent: Recent::default(),
            storage: None,
            loading: None,
        };
        let Some(root) = &profile.root else {
            return history;
        };
        let writer = writer(root, cx);
        let (ready, loaded) = oneshot::channel();
        let _ = writer.try_send(disk::Command::Load(profile.key.clone(), ready));
        history.loading = Some(cx.spawn(async move |weak, cx| {
            if let Ok(older) = loaded.await {
                let _ = weak.update(cx, |history, cx| {
                    if !older.0.is_empty() {
                        history.recent.merge(older);
                        cx.emit(HistoryEvent::Loaded);
                    }
                });
            }
        }));
        history.storage = Some((profile.key.clone(), writer));
        history
    }

    pub fn record(&mut self, visit: Visit) {
        if self.recent.record(visit.clone())
            && let Some((key, writer)) = &self.storage
        {
            let _ = writer.try_send(disk::Command::Record(key.clone(), visit));
        }
    }

    fn forget(&mut self, cx: &mut Context<Self>) {
        self.loading = None;
        self.recent = Recent::default();
        cx.emit(HistoryEvent::Cleared);
    }
}

#[cfg(test)]
mod tests;
