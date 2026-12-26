mod credentials;
mod directory;
use desktop_core::profile_path as paths;
pub(crate) use directory::{Directory, ResetTarget};
#[cfg(target_os = "macos")]
pub(crate) mod launch;
pub(crate) mod local;
mod preference_edits;
pub(crate) use preference_edits::PreferenceEdits;
pub(crate) mod previews;
mod reset;
mod restoration;
mod settings;
pub(crate) mod sidebar;
mod storage;
pub(crate) mod window;
use crate::{drafts::Drafts, layout::Layout};
use anyhow::{Context, Result};
use credentials::Credentials;
pub(crate) use credentials::{Removal, SavedServer};
pub(crate) use restoration::Replacement;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};
pub(crate) use storage::Receipts;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub settings: desktop_settings::SettingsPreferences,
    #[serde(deserialize_with = "sidebar::preference")]
    pub(crate) sidebar: sidebar::Selections,
    pub welcomed: bool,
    pub voice_panel: Option<[f32; 2]>,
    #[serde(
        deserialize_with = "sidebar::preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) main_window: Option<window::Placement>,
    pub direct_paths: bool,
    direct_paths_requested: bool,
    pub preference_device: Option<uuid::Uuid>,
    pub project_choices: desktop_projects::ProjectPreferences,
    #[serde(
        deserialize_with = "sidebar::preference",
        skip_serializing_if = "sidebar::projects::Registry::is_empty"
    )]
    pub(crate) shared_projects: sidebar::projects::Registry,
    pub last_server: Option<String>,
    #[serde(
        deserialize_with = "sidebar::preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) packaged_server: Option<sidebar::Owner>,
    pub pending_credentials: restoration::PendingCredentials,
    pub remembered: BTreeMap<String, SavedServer>,
    pub cloud_origin: Option<String>,
    pub device_origins: BTreeSet<String>,
    pub servers: BTreeMap<String, ServerState>,
}

impl Preferences {
    pub(crate) fn local_network(&self) -> desktop_ui::LocalNetwork {
        desktop_ui::LocalNetwork {
            choice: (self.direct_paths_requested || self.direct_paths).then_some(self.direct_paths),
            relay: cfg!(feature = "relay"),
        }
    }

    pub(crate) fn choose_direct_paths(&mut self, enabled: bool) {
        self.direct_paths_requested = true;
        self.direct_paths = enabled;
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ServerState {
    #[serde(
        deserialize_with = "sidebar::preference",
        skip_serializing_if = "PreferenceEdits::is_empty"
    )]
    pub(crate) preference_edits: PreferenceEdits,
    pub sidebar: bool,
    pub inspector: bool,
    pub inspector_tab: desktop_inspector::InspectorTab,
    pub inspector_collapsed: Vec<String>,
    pub recent_files: desktop_inspector::FileRecents,
    pub sidebar_width: f32,
    pub inspector_width: f32,
    pub pinned: BTreeSet<String>,
    pub grouping: Grouping,
    pub grouping_explicit: bool,
    pub group_order: Vec<String>,
    pub row_details: BTreeSet<RowDetail>,
    pub collapsed: BTreeSet<String>,
    pub selected: Option<String>,
    #[serde(alias = "new_tabs")]
    pub local_tabs: Vec<crate::layout::LocalTab>,
    pub(crate) runner_tabs: crate::layout::runner::RunnerTabs,
    pub previews: BTreeMap<String, Preview>,
    pub plugin_owners: BTreeMap<String, String>,
    pub layouts: BTreeMap<String, Layout>,
    pub preferred_model: Option<(String, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) new_chat_destination: Option<crate::launch::RememberedDestination>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) shown_harness_notices: Vec<String>,
}

impl ServerState {
    pub(crate) fn remember_harness_notice(&mut self, id: &str) -> bool {
        const HISTORY: usize = 128;
        let recent = &mut self.shown_harness_notices;
        if recent.iter().any(|prior| prior == id) {
            return false;
        }
        recent.push(id.to_owned());
        recent.drain(..recent.len().saturating_sub(HISTORY));
        true
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Preview {
    pub pane: String,
    pub path: String,
}

impl Default for ServerState {
    fn default() -> Self {
        Self {
            preference_edits: Default::default(),
            sidebar: false,
            inspector: false,
            inspector_tab: Default::default(),
            inspector_collapsed: Default::default(),
            recent_files: Default::default(),
            sidebar_width: 270.0,
            inspector_width: 260.0,
            pinned: Default::default(),
            grouping: Grouping::Flat,
            grouping_explicit: false,
            group_order: Vec::new(),
            row_details: RowDetail::ALL
                .into_iter()
                .filter(|d| *d != RowDetail::Branch)
                .collect(),
            collapsed: ["Archived".to_owned()].into(),
            selected: None,
            local_tabs: Vec::new(),
            runner_tabs: Default::default(),
            previews: BTreeMap::new(),
            plugin_owners: Default::default(),
            layouts: Default::default(),
            preferred_model: None,
            new_chat_destination: None,
            shown_harness_notices: Vec::new(),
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
    pub(crate) directory: Directory,
    pub(crate) previews: previews::Storage,
    saving: storage::Storage,
    reset: Option<reset::Reset>,
}

pub struct Writer {
    previews: tokio::task::JoinHandle<()>,
    credentials: tokio::task::JoinHandle<()>,
    preferences: tokio::task::JoinHandle<()>,
    drafts: tokio::task::JoinHandle<()>,
}

impl Profile {
    pub fn location() -> Result<PathBuf> {
        paths::configured()
    }

    pub fn open(dir: PathBuf) -> Result<(Self, Writer)> {
        let directory = directory::lock(&dir)?;
        let dir = directory.checked()?.to_owned();
        let path = dir.join("profile.json");
        let reset = reset::Reset::load(&dir)?;
        let settings = if reset.is_none() && path.try_exists()? {
            let data = fs::read(&path)?;
            serde_json::from_slice(&data).context("Could not read the desktop profile")?
        } else {
            Preferences::default()
        };
        let (drafts, draft_writer) = Drafts::open(directory.clone())?;
        let preferences = settings;
        let (saving, handle) = storage::Storage::start(directory.clone(), &preferences);
        let (credentials, credential_writer) = Credentials::new(directory.clone(), saving.clone())?;
        let (previews, preview_writer) = previews::Storage::start(
            directory.clone(),
            preferences.settings.save_chat_previews && reset.is_none(),
        );
        Ok((
            Self {
                window_identity: desktop_control::WindowIdentity::new(),
                credentials,
                previews,
                preferences,
                dir,
                directory,
                drafts,
                saving,
                reset,
            },
            Writer {
                previews: preview_writer,
                preferences: handle,
                drafts: draft_writer,
                credentials: credential_writer,
            },
        ))
    }

    pub fn save(&self) {
        self.saving.save(self.preferences.clone());
    }

    pub fn flush(&self) -> impl Future<Output = Result<()>> + use<> {
        self.saving.flush()
    }
}

impl Writer {
    pub async fn finish(self) {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            let _ = tokio::join!(
                self.preferences,
                self.drafts,
                self.credentials,
                self.previews
            );
        })
        .await;
    }
}

pub(crate) fn write(data: &impl Serialize, path: &Path) -> Result<()> {
    let folder = path.parent().context("Invalid desktop profile path")?;
    paths::profile_directory(folder)?;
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
    fn local_network_is_opt_in_and_distinguishes_first_use_from_disabling() {
        for stored in ["{}", r#"{"direct_paths":false}"#] {
            let prefs: Preferences = serde_json::from_str(stored).unwrap();
            assert_eq!(prefs.local_network().choice, None);
            assert!(!prefs.direct_paths);
        }
        let mut prefs: Preferences = serde_json::from_str(r#"{"direct_paths":true}"#).unwrap();
        assert_eq!(prefs.local_network().choice, Some(true));
        for enabled in [false, true, false] {
            prefs.choose_direct_paths(enabled);
            prefs = serde_json::from_slice(&serde_json::to_vec(&prefs).unwrap()).unwrap();
            assert_eq!(prefs.local_network().choice, Some(enabled));
            assert_eq!(prefs.direct_paths, enabled);
            assert!(prefs.cloud_origin.is_none());
        }
        assert_eq!(Preferences::default().local_network().choice, None);
    }

    #[test]
    fn harness_notices_are_remembered_across_reconnects_per_installation() {
        let mut original: ServerState = serde_json::from_str("{}").unwrap();
        assert!(original.remember_harness_notice("n1"));
        assert!(!original.remember_harness_notice("n1"));
        let mut restored: ServerState =
            serde_json::from_slice(&serde_json::to_vec(&original).unwrap()).unwrap();
        assert!(!restored.remember_harness_notice("n1"));
        assert!(ServerState::default().remember_harness_notice("n1"));
        for i in 2..=130 {
            assert!(restored.remember_harness_notice(&format!("n{i}")));
        }
        assert_eq!(restored.shown_harness_notices.len(), 128);
        assert!(!restored.remember_harness_notice("n130"));
    }

    #[tokio::test]
    async fn two_instances_cannot_overwrite_the_same_desktop_profile() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let (profile, writer) = Profile::open(dir.path().into())?;
        let locked = Profile::open(dir.path().into()).err().unwrap();
        assert!(matches!(
            locked.downcast_ref::<fs::TryLockError>(),
            Some(fs::TryLockError::WouldBlock)
        ));
        assert!(Profile::open(dir.path().join("FileDrafts/other")).is_err());
        assert!(!dir.path().join("FileDrafts").exists());
        let sibling = tempfile::tempdir()?;
        let (other, second) = Profile::open(sibling.path().into())?;
        drop((profile, other));
        writer.finish().await;
        second.finish().await;
        let (profile, writer) = Profile::open(dir.path().into())?;
        drop(profile);
        writer.finish().await;
        Ok(())
    }

    #[tokio::test]
    async fn a_late_draft_writer_keeps_the_profile_locked_after_window_close() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (profile, writer) = Profile::open(temp.path().into())?;
        let drafts = profile.drafts.clone();
        drop(profile);
        assert!(Profile::open(temp.path().into()).is_err());
        drop(drafts);
        writer.finish().await;
        let (profile, writer) = Profile::open(temp.path().into())?;
        drop(profile);
        writer.finish().await;
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn moving_another_profile_into_an_open_profile_cannot_redirect_writes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("first");
        let other = temp.path().join("second");
        let (mut profile, writer) = Profile::open(root.clone())?;
        let (replacement, second) = Profile::open(other.clone())?;
        replacement.save();
        replacement.flush().await?;
        drop(replacement);
        second.finish().await;
        let data = fs::read(other.join("profile.json"))?;
        fs::write(other.join("drafts.json"), br#"{"saved":{}}"#)?;
        let target = profile.directory.clone().prepare_reset()?;
        fs::rename(&root, temp.path().join("moved"))?;
        fs::rename(&other, &root)?;
        assert!(profile.begin_reset(target).is_err());
        assert!(!profile.reset_pending());
        profile.preferences.welcomed = true;
        profile.save();
        assert!(profile.flush().await.is_err());
        assert!(profile.drafts.clear().is_err());
        assert!(profile.drafts.cleared().await.is_err());
        drop(profile);
        writer.finish().await;
        assert!(!root.join("pending-reset.json").exists());
        assert_eq!(fs::read(root.join("profile.json"))?, data);
        assert_eq!(fs::read(root.join("drafts.json"))?, br#"{"saved":{}}"#);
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
