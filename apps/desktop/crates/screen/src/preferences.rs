use gpui::{App, Global};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Preferences {
    pub view_only: bool,
    pub dynamic_resolution: bool,
    pub forward_screenshots: bool,
    pub preferred_display_id: Option<String>,
}

pub(crate) enum Change {
    ViewOnly(bool),
    Resolution(bool),
    ForwardScreenshots(bool),
    Display(String),
}

impl Change {
    fn apply(self, values: &mut Preferences) {
        match self {
            Self::ViewOnly(value) => values.view_only = value,
            Self::Resolution(value) => values.dynamic_resolution = value,
            Self::ForwardScreenshots(value) => values.forward_screenshots = value,
            Self::Display(id) => values.preferred_display_id = Some(id),
        }
    }
}

pub(crate) struct Machine {
    id: Uuid,
    generation: u64,
    store: Store,
    pub saved: Preferences,
}

impl Machine {
    pub fn remember(&self, change: Change) {
        let _ = self
            .store
            .0
            .send(Request::Save(self.id, self.generation, change));
    }
}

#[derive(Clone)]
pub(crate) struct Store(mpsc::UnboundedSender<Request>);
impl Global for Store {}

enum Request {
    Read(Uuid, oneshot::Sender<(u64, Preferences)>),
    Save(Uuid, u64, Change),
    Reset(oneshot::Sender<io::Result<()>>),
    Flush(oneshot::Sender<()>),
}

impl Store {
    pub fn shared(cx: &mut App) -> Self {
        if let Some(store) = cx.try_global::<Self>() {
            return store.clone();
        }
        let directory = desktop_core::profile_path::configured().ok();
        let store = Self::open(directory.map(|d| d.join("screen-sharing")));
        let writer = store.clone();
        cx.on_app_quit(move |_| {
            let (done, finished) = oneshot::channel();
            let _ = writer.0.send(Request::Flush(done));
            async move {
                let _ = finished.await;
            }
        })
        .detach();
        cx.set_global(store.clone());
        store
    }

    fn open(root: Option<PathBuf>) -> Self {
        let (writer, mut reader) = mpsc::unbounded_channel();
        desktop_core::spawn(async move {
            let mut generation = 0;
            let mut machines = HashMap::<Uuid, Record>::new();
            while let Some(request) = reader.recv().await {
                match request {
                    Request::Read(id, reply) => {
                        let record = match machines.entry(id) {
                            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                            std::collections::hash_map::Entry::Vacant(entry) => {
                                let path = root.as_ref().map(|d| d.join(format!("{id}.json")));
                                entry.insert(Record::load(path).await)
                            }
                        };
                        let _ = reply.send((generation, record.values.clone()));
                    }
                    Request::Save(id, version, change) => {
                        if version == generation
                            && let Some(record) = machines.get_mut(&id)
                        {
                            record.update(change).await;
                        }
                    }
                    Request::Reset(reply) => {
                        generation += 1;
                        machines.clear();
                        let result = match root.as_deref() {
                            Some(path) => clear(path).await,
                            None => Ok(()),
                        };
                        let _ = reply.send(result);
                    }
                    Request::Flush(done) => {
                        let _ = done.send(());
                    }
                }
            }
        });
        Self(writer)
    }

    fn reset(&self) -> impl Future<Output = io::Result<()>> + use<> {
        let (reply, result) = oneshot::channel();
        let _ = self.0.send(Request::Reset(reply));
        async move { result.await.map_err(io::Error::other)? }
    }

    pub async fn load(&self, key: &str) -> Option<Arc<Machine>> {
        let id = Uuid::parse_str(key).ok()?;
        let (reply, read) = oneshot::channel();
        self.0.send(Request::Read(id, reply)).ok()?;
        let (generation, saved) = read.await.ok()?;
        Some(Arc::new(Machine {
            id,
            generation,
            saved,
            store: self.clone(),
        }))
    }
}

pub fn reset_local(cx: &mut App) -> impl Future<Output = io::Result<()>> + use<> {
    Store::shared(cx).reset()
}

async fn clear(root: &Path) -> io::Result<()> {
    let path = root.to_owned();
    tokio::task::spawn_blocking(move || desktop_core::preferences::clear_screen_preferences(&path))
        .await
        .map_err(io::Error::other)?
}

#[derive(Default)]
struct Record {
    path: Option<PathBuf>,
    values: Preferences,
}

impl Record {
    async fn load(path: Option<PathBuf>) -> Self {
        let Some(path) = path else {
            return Self::default();
        };
        let values = match tokio::fs::read(&path).await {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(data) => data,
                Err(_) => return Self::default(),
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => Preferences::default(),
            Err(_) => return Self::default(),
        };
        Self {
            path: Some(path),
            values,
        }
    }

    async fn update(&mut self, change: Change) {
        let before = self.values.clone();
        change.apply(&mut self.values);
        if self.values == before {
            return;
        }
        if let Some(path) = self.path.clone() {
            let values = self.values.clone();
            let _ = tokio::task::spawn_blocking(move || write(&path, &values)).await;
        }
    }
}

fn write(path: &Path, values: &Preferences) -> io::Result<()> {
    let folder = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(folder)?;
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    file.write_all(&serde_json::to_vec(values)?)?;
    file.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "00000000-0000-4000-8000-000000000001";
    const B: &str = "00000000-0000-4000-8000-000000000002";

    #[tokio::test]
    async fn edits_merge_across_panes_and_only_affect_the_chosen_machine_in_this_profile() {
        let dir = tempfile::tempdir().unwrap();
        let open = || Store::open(Some(dir.path().to_owned()));
        let store = open();
        let a = store.load(A).await.unwrap();
        let other = store.load(A).await.unwrap();
        assert!(!a.saved.view_only && !a.saved.forward_screenshots && !a.saved.dynamic_resolution);
        a.remember(Change::ViewOnly(true));
        other.remember(Change::Resolution(true));
        a.remember(Change::ForwardScreenshots(true));
        other.remember(Change::Display("vnc:desktop".into()));
        assert!(!store.load(B).await.unwrap().saved.view_only);
        let saved = open().load(A).await.unwrap();
        assert!(
            saved.saved.dynamic_resolution
                && saved.saved.view_only
                && saved.saved.forward_screenshots
        );
        assert_eq!(
            saved.saved.preferred_display_id.as_deref(),
            Some("vnc:desktop")
        );
        assert!(store.load("../other").await.is_none());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn reset_clears_all_machines_and_rejects_old_pane_writes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("screen-sharing");
        let store = Store::open(Some(root.clone()));
        let stale = store.load(A).await.unwrap();
        stale.remember(Change::Resolution(true));
        store
            .load(B)
            .await
            .unwrap()
            .remember(Change::ViewOnly(true));
        store.reset().await.unwrap();
        assert!(!root.exists());
        let fresh = store.load(A).await.unwrap();
        stale.remember(Change::Resolution(true));
        fresh.remember(Change::ForwardScreenshots(true));
        assert!(!store.load(B).await.unwrap().saved.view_only);
        let check = Store::open(Some(root)).load(A).await.unwrap();
        assert!(!check.saved.dynamic_resolution);
        assert!(check.saved.forward_screenshots);
    }

    #[tokio::test]
    async fn unreadable_settings_stay_intact_and_edits_still_work_in_memory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("{A}.json"));
        fs::write(&path, b"invalid").unwrap();
        let store = Store::open(Some(dir.path().to_owned()));
        store
            .load(A)
            .await
            .unwrap()
            .remember(Change::ViewOnly(true));
        assert!(store.load(A).await.unwrap().saved.view_only);
        assert_eq!(fs::read(path).unwrap(), b"invalid");
    }
}
