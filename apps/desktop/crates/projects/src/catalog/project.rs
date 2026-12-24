use anyhow::{Result, ensure};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer};

use super::{date, remote};
use crate::{
    paths,
    setup::{Base, Location},
};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub id: String,
    pub name: String,
    pub worktree_base: Option<Base>,
    #[serde(default, deserialize_with = "run_location")]
    pub default_run_location: Option<Location>,
    repo_key: Option<String>,
    #[serde(default, deserialize_with = "remote::deserialize")]
    repo_url: Option<remote::Remote>,
    #[serde(skip)]
    pub(super) last_workspace: Option<DateTime<Utc>>,
    #[serde(deserialize_with = "date")]
    pub(super) created_at: Option<DateTime<Utc>>,
    pub(super) origin: Option<String>,
    locations: Vec<Folder>,
    #[serde(default)]
    is_scratch: bool,
    #[serde(default)]
    is_bot: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Folder {
    server_id: Option<String>,
    folder_path: String,
    is_git_repository: Option<bool>,
}

impl Project {
    fn folder(&self) -> Option<&Folder> {
        let probed = self
            .locations
            .iter()
            .find(|location| location.is_git_repository.is_some())
            .or_else(|| self.locations.first())?;
        if probed.server_id.is_none() {
            return Some(probed);
        }
        self.locations
            .iter()
            .find(|location| location.server_id == probed.server_id)
    }

    pub fn machine(&self) -> Option<&str> {
        self.folder()?.server_id.as_deref()
    }

    pub fn repository(&self) -> Option<&str> {
        self.repo_key
            .as_deref()
            .filter(|key| !key.trim().is_empty())
    }

    pub fn remote(&self) -> Option<&str> {
        let remote = self.repo_url.as_ref()?;
        (remote.key == self.repository()?).then_some(remote.url.as_str())
    }

    pub fn belongs_to(&self, machine: &str) -> bool {
        self.machine().is_none_or(|id| id == machine)
    }

    pub fn member_order(&self, other: &Self) -> std::cmp::Ordering {
        self.created_at
            .cmp(&other.created_at)
            .then_with(|| self.machine().cmp(&other.machine()))
            .then_with(|| {
                self.id
                    .to_ascii_uppercase()
                    .cmp(&other.id.to_ascii_uppercase())
            })
    }

    pub fn is_git(&self) -> bool {
        self.folder().and_then(|folder| folder.is_git_repository) == Some(true)
    }

    pub fn path(&self) -> &str {
        self.folder().map_or("", |location| &location.folder_path)
    }

    pub fn on_machine(&mut self, machine: &str) {
        if self
            .locations
            .iter()
            .any(|folder| folder.server_id.is_some())
        {
            self.locations
                .retain(|folder| folder.server_id.as_deref() == Some(machine));
        }
    }

    pub(super) fn available(&self) -> bool {
        !self.is_scratch
            && !self.is_bot
            && !matches!(self.id.trim(), "" | "." | "..")
            && paths::folder_key(self.path()).is_some()
    }

    pub(super) fn imported(&self) -> bool {
        self.origin.as_deref() == Some("imported")
    }

    pub fn selectable(self) -> Result<Self> {
        ensure!(self.available(), "This folder is unavailable as a project.");
        Ok(self)
    }

    pub fn added(mut self, machine: Option<&str>, path: Option<&str>) -> Result<Self> {
        if let Some(machine) = machine {
            self.on_machine(machine);
        }
        let project = self.selectable()?;
        ensure!(
            path.is_none_or(|path| paths::same_folder(project.path(), path)),
            "The server returned a different folder."
        );
        Ok(project)
    }
}

pub(super) fn folder_keys(project: &Project) -> impl Iterator<Item = String> + '_ {
    project
        .locations
        .iter()
        .filter_map(|folder| paths::folder_key(&folder.folder_path))
}

fn run_location<'de, D: Deserializer<'de>>(decoder: D) -> Result<Option<Location>, D::Error> {
    let value = Option::<String>::deserialize(decoder)?;
    Ok(match value.as_deref() {
        Some("newWorktree") => Some(Location::NewWorktree),
        Some("projectDirectory") => Some(Location::ProjectDirectory),
        _ => None,
    })
}
