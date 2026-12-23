use crate::layout::Layout;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::watch;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub settings: desktop_settings::SettingsPreferences,
    pub last_server: Option<String>,
    pub servers: BTreeMap<String, ServerState>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ServerState {
    pub sidebar: bool,
    pub inspector: bool,
    pub sidebar_width: f32,
    pub inspector_width: f32,
    pub pinned: BTreeSet<String>,
    pub collapsed: BTreeSet<String>,
    pub selected: Option<String>,
    pub layouts: BTreeMap<String, Layout>,
    pub preferred_model: Option<(String, String)>,
}

impl Default for ServerState {
    fn default() -> Self {
        Self {
            sidebar: false,
            inspector: false,
            sidebar_width: 270.0,
            inspector_width: 320.0,
            pinned: Default::default(),
            collapsed: Default::default(),
            selected: None,
            layouts: Default::default(),
            preferred_model: None,
        }
    }
}

pub struct Profile {
    pub preferences: Preferences,
    saving: watch::Sender<Arc<Preferences>>,
}

pub struct Writer(tokio::task::JoinHandle<()>);

impl Profile {
    pub fn load() -> Result<(Self, Writer)> {
        let dir = match env::var_os("CODEVISOR_DESKTOP_DATA") {
            Some(path) => PathBuf::from(path),
            None => dirs::data_local_dir()
                .context("Missing local app data directory")?
                .join("Codevisor Rust Alpha"),
        };
        let path = dir.join("profile.json");
        let settings = if path.try_exists()? {
            let data = fs::read(&path)?;
            serde_json::from_slice(&data).context("Could not read the desktop profile")?
        } else {
            Preferences::default()
        };
        let (saving, mut receiver) = watch::channel(Arc::new(settings));
        let preferences = receiver.borrow().as_ref().clone();
        let handle = desktop_core::spawn(async move {
            while receiver.changed().await.is_ok() {
                let current = receiver.borrow_and_update().clone();
                let path = path.clone();
                let result = tokio::task::spawn_blocking(move || write(&current, &path)).await;
                if let Ok(Err(error)) = result {
                    eprintln!("Cannot save desktop preferences. {error}");
                }
            }
        });
        Ok((
            Self {
                preferences,
                saving,
            },
            Writer(handle),
        ))
    }

    pub fn save(&self) {
        self.saving.send_replace(Arc::new(self.preferences.clone()));
    }
}

impl Writer {
    pub async fn finish(self) {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), self.0).await;
    }
}

fn write(data: &Preferences, path: &Path) -> Result<()> {
    let folder = path.parent().context("Invalid desktop profile path")?;
    fs::create_dir_all(folder)?;
    let mut staged = tempfile::NamedTempFile::new_in(folder)?;
    serde_json::to_writer(&mut staged, data)?;
    staged.flush()?;
    staged.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_servers_survive_atomic_replacement() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("profile.json");
        let mut preferences = Preferences::default();
        write(&preferences, &path)?;
        let alpha = preferences.servers.entry("alpha".into()).or_default();
        alpha.pinned.insert("one".into());
        alpha.selected = Some("one".into());
        preferences
            .servers
            .entry("beta".into())
            .or_default()
            .sidebar = true;
        write(&preferences, &path)?;
        let restored: Preferences = serde_json::from_slice(&fs::read(&path)?)?;
        assert!(restored.servers["alpha"].pinned.contains("one"));
        assert!(restored.servers["beta"].pinned.is_empty());
        assert!(restored.servers["beta"].sidebar);
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }
}
