mod disk;
mod stores;
mod tabs;
pub use tabs::TabLabels;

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

pub(crate) const MAX_HISTORY: usize = 200;
const MAX_URL_BYTES: usize = 16 * 1024;

#[derive(Clone, Hash, Eq, PartialEq)]
pub struct BrowserProfile {
    root: Option<PathBuf>,
    owner: stores::Owner,
    pub(crate) key: String,
}

impl BrowserProfile {
    pub fn new(profile_directory: impl Into<PathBuf>, machine_id: &str) -> Self {
        Self::scoped(
            Some(profile_directory.into()),
            stores::Owner::Machine(machine_id.into()),
        )
    }

    pub fn for_machine(machine_id: &str) -> Self {
        Self::scoped(
            default_directory(),
            stores::Owner::Machine(machine_id.into()),
        )
    }

    pub fn for_client(client: &Client) -> Option<Self> {
        if client.is_relayed() {
            return None;
        }
        Some(Self::scoped(
            default_directory(),
            stores::Owner::Origin(client.base_url().into()),
        ))
    }

    fn scoped(root: Option<PathBuf>, owner: stores::Owner) -> Self {
        let root = root.and_then(|path| absolute(&path).ok());
        let key = Self::store_key(root.as_deref(), &owner);
        Self { root, key, owner }
    }

    fn store_key(root: Option<&Path>, owner: &stores::Owner) -> String {
        let (kind, id) = owner.parts();
        let mut hash = Sha256::new();
        if let Some(root) = root {
            hash.update(root.as_os_str().as_encoded_bytes());
        }
        hash.update([0]);
        hash.update(kind);
        hash.update([0]);
        hash.update(id);
        hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
    }

    fn is_bound_to(&self, root: &Path) -> bool {
        self.root.as_deref() == Some(root) && self.key == Self::store_key(Some(root), &self.owner)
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

    pub fn clear_history(&self, cx: &mut App) -> Task<io::Result<()>> {
        if let Some(history) = cx.default_global::<Histories>().0.get(self).cloned() {
            history.update(cx, History::forget);
        }
        let Some(root) = &self.root else {
            return Task::ready(Ok(()));
        };
        let key = self.key.clone();
        request(root, cx, |reply| disk::Command::Clear(key, reply))
    }

    pub fn preflight_reset_local(profile_directory: &Path, cx: &mut App) -> Task<io::Result<()>> {
        match absolute(profile_directory) {
            Ok(root) => request(&root, cx, disk::Command::PreflightReset),
            Err(error) => Task::ready(Err(error)),
        }
    }

    pub fn reset_local(profile_directory: &Path, cx: &mut App) -> Task<io::Result<()>> {
        let root = match absolute(profile_directory) {
            Ok(root) => root,
            Err(error) => return Task::ready(Err(error)),
        };
        let active: Vec<_> = cx
            .default_global::<Histories>()
            .0
            .extract_if(|profile, _| profile.root.as_ref() == Some(&root))
            .collect();
        let history_reset = request(&root, cx, disk::Command::Reset);
        let sessions = stores::reset(
            &root,
            active.iter().map(|(profile, _)| profile.clone()).collect(),
            cx,
        );
        for (profile, history) in active {
            history.update(cx, History::reset);
            if profile.is_bound_to(&root) {
                crate::downloads::Downloads::reset(&profile.key, cx);
            }
        }
        cx.spawn(async move |_| {
            let (history, sessions) = futures::join!(history_reset, sessions);
            sessions.and(history)
        })
    }
}

fn absolute(path: &Path) -> io::Result<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(io::Error::other("Missing browser profile directory"));
    }
    Ok(std::path::absolute(path)?.components().collect())
}

fn request(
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

pub(crate) fn redirected(info: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    info.is_symlink()
}

#[cfg(target_os = "windows")]
pub(crate) fn plugin_directory_key() -> io::Result<String> {
    let root = default_directory().ok_or_else(|| io::Error::other("Missing plugin profile"))?;
    let path = absolute(&root)?;
    let digest = Sha256::digest(path.as_os_str().as_encoded_bytes());
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn default_directory() -> Option<PathBuf> {
    desktop_core::profile_path::configured().ok()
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
    pub icons: crate::favicon::Icons,
    storage: Option<(String, Sender<disk::Command>)>,
    loading: Option<Task<()>>,
}

pub(crate) enum HistoryEvent {
    Loaded,
    Cleared,
    Reset,
}
impl EventEmitter<HistoryEvent> for History {}

impl History {
    fn open(profile: &BrowserProfile, cx: &mut Context<Self>) -> Self {
        let mut history = Self {
            recent: Recent::default(),
            icons: Default::default(),
            storage: None,
            loading: None,
        };
        let Some(root) = &profile.root else {
            return history;
        };
        let writer = writer(root, cx);
        let (ready, loaded) = oneshot::channel();
        let _ = writer.try_send(disk::Command::Load(profile.key.clone(), ready));
        let (ready, icons) = oneshot::channel();
        let _ = writer.try_send(disk::Command::LoadIcons(profile.key.clone(), ready));
        history.loading = Some(cx.spawn(async move |weak, cx| {
            if let Ok(older) = loaded.await {
                let _ = weak.update(cx, |history, cx| {
                    if !older.0.is_empty() {
                        history.recent.merge(older);
                        cx.emit(HistoryEvent::Loaded);
                        cx.notify();
                    }
                });
            }
            if let Ok(icons) = icons.await {
                let _ = weak.update(cx, |history, cx| {
                    history.icons.merge(icons);
                    cx.notify();
                });
            }
        }));
        history.storage = Some((profile.key.clone(), writer));
        history
    }

    pub fn record(&mut self, visit: Visit, cx: &mut Context<Self>) {
        if !self.recent.record(visit.clone()) {
            return;
        }
        cx.notify();
        if let Some((key, writer)) = &self.storage {
            let _ = writer.try_send(disk::Command::Record(key.clone(), visit));
        }
    }

    pub fn record_icon(
        &mut self,
        page: &url::Url,
        icon: crate::favicon::Icon,
        cx: &mut Context<Self>,
    ) {
        let previous = self.icons.image(page);
        if previous
            .as_ref()
            .is_none_or(|old| old.bytes() != icon.image.bytes())
            && let Some((key, writer)) = &self.storage
        {
            let _ = writer.try_send(disk::Command::Icon(
                key.clone(),
                page.origin(),
                icon.image.clone(),
            ));
        }
        self.icons.store(page, icon);
        cx.notify();
    }

    fn reset(&mut self, cx: &mut Context<Self>) {
        self.storage = None;
        self.clear(HistoryEvent::Reset, cx);
    }

    fn forget(&mut self, cx: &mut Context<Self>) {
        self.clear(HistoryEvent::Cleared, cx);
    }

    fn clear(&mut self, event: HistoryEvent, cx: &mut Context<Self>) {
        self.loading = None;
        self.recent = Recent::default();
        self.icons = Default::default();
        cx.emit(event);
        cx.notify();
    }
}

#[cfg(test)]
mod tests;
