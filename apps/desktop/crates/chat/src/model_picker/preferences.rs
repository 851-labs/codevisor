use std::collections::BTreeMap;
use std::path::Path;

use gpui::{App, AppContext, Global};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot, watch};

use super::Model;

mod storage;
#[cfg(test)]
mod tests;

const RECENT_LIMIT: usize = 5;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub(super) struct ModelKey {
    #[serde(rename = "harnessID")]
    harness: String,
    #[serde(rename = "modelValue")]
    value: String,
}

impl From<&Model> for ModelKey {
    fn from(model: &Model) -> Self {
        Self {
            harness: model.harness.clone(),
            value: model.value.clone(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default)]
pub(super) struct Saved {
    #[serde(rename = "composer.favoriteModels")]
    pub favorites: Vec<ModelKey>,
    #[serde(rename = "composer.recentModels")]
    pub recent: Vec<ModelKey>,
    settings: BTreeMap<String, BTreeMap<String, BTreeMap<String, String>>>,
}

#[derive(Clone)]
enum Edit {
    Favorite(ModelKey, bool),
    Favorites(Vec<ModelKey>),
    Recent(ModelKey),
    Setting(ModelKey, String, String),
    Reset,
}

#[derive(Default)]
struct Loading {
    edits: Vec<Edit>,
    ready: watch::Sender<()>,
}

#[derive(Default)]
pub struct ModelPreferences {
    pub(super) saved: Saved,
    writer: Option<mpsc::UnboundedSender<storage::Command>>,
    pending: Option<Loading>,
}

impl Global for ModelPreferences {}

impl ModelPreferences {
    pub fn install(directory: &Path, cx: &mut App) {
        if cx.try_global::<Self>().is_some_and(|p| p.writer.is_some()) {
            return;
        }
        let (ready, loaded) = oneshot::channel();
        let (writer, commands) = mpsc::unbounded_channel();
        cx.background_spawn(storage::run(directory.to_owned(), commands, ready))
            .detach();
        cx.spawn(async move |cx| {
            let saved = loaded.await.unwrap_or_default();
            cx.update(|cx| cx.global_mut::<Self>().loaded(saved));
        })
        .detach();
        cx.on_app_quit({
            let writer = writer.clone();
            move |_| {
                let (send, flushed) = oneshot::channel();
                let _ = writer.send(storage::Command::Flush(send));
                async move {
                    if !matches!(flushed.await, Ok(true)) {
                        eprintln!("Could not finish saving model preferences.");
                    }
                }
            }
        })
        .detach();
        let prefs = cx.default_global::<Self>();
        prefs.writer = Some(writer);
        prefs.pending = Some(Loading::default());
    }

    pub fn ready(cx: &App) -> impl Future<Output = ()> + use<> {
        let wait = cx
            .try_global::<Self>()
            .and_then(|prefs| prefs.pending.as_ref())
            .map(|loading| loading.ready.subscribe());
        async move {
            if let Some(mut wait) = wait {
                let _ = wait.changed().await;
            }
        }
    }

    pub fn remember_model(model: &Model, cx: &mut App) {
        cx.default_global::<Self>().edit(Edit::Recent(model.into()));
    }

    pub fn remember_setting(model: &Model, option: &crate::Setting, cx: &mut App) -> bool {
        if !option.model_setting() || !option.offers(&option.current_value) {
            return false;
        }
        cx.default_global::<Self>().edit(Edit::Setting(
            model.into(),
            option.id.clone(),
            option.current_value.clone(),
        ));
        true
    }

    pub fn settings(model: &Model, cx: &App) -> BTreeMap<String, String> {
        cx.try_global::<Self>()
            .and_then(|prefs| prefs.saved.settings.get(&model.harness))
            .and_then(|models| models.get(&model.value))
            .cloned()
            .unwrap_or_default()
    }

    pub fn favorites(&self) -> Option<serde_json::Value> {
        self.pending
            .is_none()
            .then(|| serde_json::json!(self.saved.favorites))
    }

    pub fn set_favorites(&mut self, value: serde_json::Value) -> bool {
        if self.pending.is_some() {
            return false;
        }
        let Ok(keys) = serde_json::from_value::<Vec<ModelKey>>(value) else {
            return false;
        };
        if self.saved.favorites == keys {
            return false;
        }
        self.edit(Edit::Favorites(keys));
        true
    }

    pub(super) fn toggle(key: ModelKey, cx: &mut App) {
        let prefs = cx.default_global::<Self>();
        let favorite = !prefs.saved.favorites.contains(&key);
        prefs.edit(Edit::Favorite(key, favorite));
    }

    pub(crate) fn reset(profile: &Path, cx: &mut App) -> impl Future<Output = bool> + use<> {
        Self::install(profile, cx);
        let prefs = cx.global_mut::<Self>();
        prefs.edit(Edit::Reset);
        let (done, result) = oneshot::channel();
        if let Some(writer) = &prefs.writer {
            let _ = writer.send(storage::Command::Flush(done));
        }
        async move { result.await.unwrap_or(false) }
    }

    fn edit(&mut self, edit: Edit) {
        self.saved.apply(&edit);
        if let Some(pending) = &mut self.pending {
            pending.edits.push(edit.clone());
        }
        if let Some(writer) = &self.writer {
            let _ = writer.send(storage::Command::Edit(edit));
        }
    }

    fn loaded(&mut self, mut saved: Saved) {
        let loading = self.pending.take().unwrap_or_default();
        for edit in loading.edits {
            saved.apply(&edit);
        }
        self.saved = saved;
        let _ = loading.ready.send(());
    }
}

impl Saved {
    fn apply(&mut self, edit: &Edit) {
        match edit {
            Edit::Favorites(keys) => self.favorites.clone_from(keys),
            Edit::Favorite(key, favorite) => {
                if !favorite {
                    self.favorites.retain(|item| item != key);
                } else if !self.favorites.contains(key) {
                    self.favorites.push(key.clone());
                }
            }
            Edit::Recent(key) => {
                self.recent.retain(|item| item != key);
                self.recent.insert(0, key.clone());
                self.recent.truncate(RECENT_LIMIT);
            }
            Edit::Setting(key, id, value) => {
                self.settings
                    .entry(key.harness.clone())
                    .or_default()
                    .entry(key.value.clone())
                    .or_default()
                    .insert(id.clone(), value.clone());
            }
            Edit::Reset => *self = Self::default(),
        }
    }
}
