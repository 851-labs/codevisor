mod credentials;
use crate::{drafts::Drafts, layout::Layout};
use anyhow::{Context, Result};
use credentials::Credentials;
pub(crate) use credentials::SavedServer;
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
    pub project_choices: desktop_projects::ProjectPreferences,
    pub last_server: Option<String>,
    pub remembered: BTreeMap<String, SavedServer>,
    pub cloud_origin: Option<String>,
    pub device_origins: BTreeSet<String>,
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
    pub grouping: Grouping,
    pub group_order: Vec<String>,
    pub row_details: BTreeSet<RowDetail>,
    pub collapsed: BTreeSet<String>,
    pub selected: Option<String>,
    pub new_tabs: Vec<crate::layout::NewTab>,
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
            grouping: Grouping::Flat,
            group_order: Vec::new(),
            row_details: RowDetail::ALL
                .into_iter()
                .filter(|d| *d != RowDetail::Branch)
                .collect(),
            collapsed: ["Archived".to_owned()].into(),
            selected: None,
            new_tabs: Vec::new(),
            layouts: Default::default(),
            preferred_model: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Grouping {
    #[default]
    Flat,
    Project,
    Machine,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RowDetail {
    PullRequest,
    Machine,
    Status,
    Project,
    Branch,
    Handle,
}

impl RowDetail {
    pub const ALL: [Self; 6] = [
        Self::PullRequest,
        Self::Machine,
        Self::Status,
        Self::Project,
        Self::Branch,
        Self::Handle,
    ];
}

pub struct Profile {
    pub credentials: Credentials,
    pub window_identity: desktop_control::WindowIdentity,
    pub preferences: Preferences,
    pub drafts: Drafts,
    pub dir: PathBuf,
    saving: watch::Sender<Arc<Preferences>>,
}

pub struct Writer {
    credentials: tokio::task::JoinHandle<()>,
    preferences: tokio::task::JoinHandle<()>,
    drafts: tokio::task::JoinHandle<()>,
    _lock: fs::File,
}

impl Profile {
    pub fn load() -> Result<(Self, Writer)> {
        let dir = match env::var_os("CODEVISOR_DESKTOP_DATA") {
            Some(path) => PathBuf::from(path),
            None => dirs::data_local_dir()
                .context("Missing local app data directory")?
                .join("Codevisor Rust Alpha"),
        };
        Self::open(dir)
    }

    fn open(dir: PathBuf) -> Result<(Self, Writer)> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&dir)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("client.lock"))?;
        lock.try_lock()
            .context("This Rust profile is already open. Choose a different --profile.")?;
        let path = dir.join("profile.json");
        let settings = if path.try_exists()? {
            let data = fs::read(&path)?;
            serde_json::from_slice(&data).context("Could not read the desktop profile")?
        } else {
            Preferences::default()
        };
        let (drafts, draft_writer) = Drafts::load(&dir)?;
        let (credentials, credential_writer) = Credentials::new(&dir);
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
                window_identity: desktop_control::WindowIdentity::new(),
                credentials,
                preferences,
                dir,
                drafts,
                saving,
            },
            Writer {
                preferences: handle,
                drafts: draft_writer,
                credentials: credential_writer,
                _lock: lock,
            },
        ))
    }

    pub fn save(&self) {
        self.saving.send_replace(Arc::new(self.preferences.clone()));
    }
}

impl Writer {
    pub async fn finish(self) {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            let _ = tokio::join!(self.preferences, self.drafts, self.credentials);
        })
        .await;
    }
}

pub(crate) fn write(data: &impl Serialize, path: &Path) -> Result<()> {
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
    #[tokio::test]
    async fn two_instances_cannot_overwrite_the_same_desktop_profile() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let (profile, writer) = Profile::open(dir.path().into())?;
        assert!(Profile::open(dir.path().into()).is_err());
        let (other, second) = Profile::open(dir.path().join("other"))?;
        drop((profile, other));
        writer.finish().await;
        second.finish().await;
        let (profile, writer) = Profile::open(dir.path().into())?;
        drop(profile);
        writer.finish().await;
        Ok(())
    }

    #[test]
    fn independent_servers_survive_atomic_replacement() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("profile.json");
        let mut preferences = Preferences::default();
        write(&preferences, &path)?;
        preferences
            .project_choices
            .favorites
            .push("project-a".into());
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
        assert_eq!(restored.project_choices, preferences.project_choices);
        assert!(restored.servers["alpha"].pinned.contains("one"));
        assert!(restored.servers["beta"].pinned.is_empty());
        assert!(restored.servers["beta"].sidebar);
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }
}
