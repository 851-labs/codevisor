use super::{Preferences, Profile, ResetTarget, write};
use anyhow::{Result, ensure};
use desktop_credentials::Kind;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, fs, path::Path};

const FILE: &str = "pending-reset.json";

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
pub(super) struct Reset {
    version: u8,
    menu_bar_mode: bool,
    devices: BTreeSet<String>,
    direct: Vec<String>,
    cloud: Option<String>,
    #[serde(default)]
    retired_cloud: BTreeSet<String>,
}

impl Reset {
    pub(super) fn load(root: &Path) -> Result<Option<Self>> {
        let path = root.join(FILE);
        if !path.try_exists()? {
            return Ok(None);
        }
        let plan: Self = serde_json::from_slice(&fs::read(path)?)?;
        ensure!(
            plan.version == 1,
            "This reset needs a newer version of Codevisor Rust Alpha."
        );
        Ok(Some(plan))
    }

    fn capture(settings: &Preferences) -> Self {
        let mut direct = settings.direct_credentials();
        let mut retired_cloud = BTreeSet::new();
        for (kind, origin) in settings.pending_credentials.removals() {
            match kind {
                Kind::Direct => direct.push(origin),
                Kind::Cloud => {
                    retired_cloud.insert(origin);
                }
                Kind::Device => {}
            }
        }
        Self {
            version: 1,
            menu_bar_mode: settings.settings.menu_bar_mode,
            devices: settings.device_origins.clone(),
            direct,
            retired_cloud,
            cloud: settings.cloud_credential().map(str::to_owned),
        }
    }

    fn credentials(&self) -> impl Iterator<Item = (Kind, String)> + '_ {
        self.direct
            .iter()
            .cloned()
            .map(|origin| (Kind::Direct, origin))
            .chain(
                self.cloud
                    .iter()
                    .chain(&self.retired_cloud)
                    .cloned()
                    .map(|origin| (Kind::Cloud, origin)),
            )
            .chain(
                self.devices
                    .iter()
                    .cloned()
                    .map(|origin| (Kind::Device, origin)),
            )
    }
}

impl Profile {
    pub fn reset_pending(&self) -> bool {
        self.reset.is_some()
    }

    pub fn begin_reset(&mut self, target: ResetTarget) -> Result<()> {
        target.verify(&self.directory)?;
        if self.reset.is_none() {
            let plan = Reset::capture(&self.preferences);
            write(&plan, &self.dir.join(FILE))?;
            self.reset = Some(plan);
        }
        ensure!(
            Reset::load(&self.dir)? == self.reset,
            "The reset record has changed."
        );
        Ok(())
    }

    pub fn erase_credentials(&self) -> impl Future<Output = Result<()>> + use<> {
        let requests = self
            .reset
            .iter()
            .flat_map(Reset::credentials)
            .map(|(kind, origin)| self.credentials.forget(kind, origin))
            .collect::<Vec<_>>();
        async move {
            let mut failed = false;
            for request in requests {
                failed |= !matches!(request.await, Ok(super::Removal::Deleted));
            }
            ensure!(!failed, "Could not clear the system credential store.");
            Ok(())
        }
    }

    pub fn erase_preferences(&mut self) {
        let Some(reset) = &self.reset else { return };
        self.preferences = Preferences::default();
        self.preferences.settings.menu_bar_mode = reset.menu_bar_mode;
        self.save();
    }

    pub fn finish_reset(&mut self) -> Result<()> {
        self.directory.checked()?;
        ensure!(
            self.reset.is_some() && Reset::load(&self.dir)? == self.reset,
            "The reset record has changed."
        );
        fs::remove_file(self.dir.join(FILE))?;
        self.reset = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reopening_an_interrupted_reset_preserves_cleanup_targets_without_restoring_user_data()
    -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (mut profile, writer) = Profile::open(temp.path().into())?;
        profile.preferences.cloud_origin = Some("https://retired.example".into());
        profile.preferences.forget_cloud();
        profile.preferences.cloud_origin = Some("https://cloud.example".into());
        profile.preferences.replace_token(
            "https://former.example".into(),
            super::super::SavedServer {
                preview_id: None,
                name: "private".into(),
                machine_id: "old".into(),
                instance_id: None,
                needs_token: true,
            },
        );
        assert!(profile.preferences.forget_direct("https://former.example"));
        profile.preferences.welcomed = true;
        profile.preferences.settings.menu_bar_mode = true;
        profile
            .preferences
            .device_origins
            .insert("https://cloud.example".into());
        profile.preferences.replace_token(
            "https://desktop.example".into(),
            super::super::SavedServer {
                preview_id: None,
                name: "private".into(),
                machine_id: "local".into(),
                instance_id: None,
                needs_token: true,
            },
        );
        profile.save();
        profile.flush().await?;
        profile.begin_reset(profile.directory.clone().prepare_reset()?)?;
        let data = fs::read_to_string(temp.path().join(FILE))?;
        assert!(!data.contains("private"));
        drop(profile);
        writer.finish().await;
        let (mut profile, writer) = Profile::open(temp.path().into())?;
        assert!(profile.reset_pending());
        assert!(!profile.preferences.welcomed);
        assert!(profile.preferences.cloud_origin.is_none());
        profile.begin_reset(profile.directory.clone().prepare_reset()?)?;
        let targets = profile
            .reset
            .as_ref()
            .unwrap()
            .credentials()
            .collect::<Vec<_>>();
        assert_eq!(
            targets,
            [
                (Kind::Direct, "https://desktop.example".into()),
                (Kind::Direct, "https://former.example".into()),
                (Kind::Cloud, "https://cloud.example".into()),
                (Kind::Cloud, "https://retired.example".into()),
                (Kind::Device, "https://cloud.example".into()),
            ]
        );
        profile.erase_preferences();
        profile.flush().await?;
        assert!(profile.preferences.settings.menu_bar_mode);
        profile.finish_reset()?;
        drop(profile);
        writer.finish().await;
        let (profile, writer) = Profile::open(temp.path().into())?;
        assert!(!profile.reset_pending());
        assert!(!profile.preferences.welcomed);
        assert!(profile.preferences.cloud_origin.is_none());
        drop(profile);
        writer.finish().await;
        Ok(())
    }

    #[test]
    fn screen_cleanup_preserves_unrelated_files_and_folders() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("screen-sharing");
        let prefs = path.join(format!("{}.json", uuid::Uuid::new_v4()));
        fs::create_dir_all(path.join("work"))?;
        fs::write(path.join("work/photos"), b"keep")?;
        fs::write(path.join("prefs.json"), b"keep")?;
        fs::write(&prefs, b"{}")?;
        desktop_core::preferences::clear_screen_preferences(&path)?;
        assert!(!prefs.exists());
        assert!(path.join("work/photos").exists());
        assert!(path.join("prefs.json").exists());
        Ok(())
    }
}
