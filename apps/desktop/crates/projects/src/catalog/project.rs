use anyhow::{Result, ensure};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer};

use super::{date, remote};
use crate::{
    paths,
    routes::valid_id,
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
    repo_url: Option<remote::Remote>,
    #[serde(skip)]
    pub(super) last_workspace: Option<DateTime<Utc>>,
    #[serde(deserialize_with = "date")]
    pub(crate) created_at: Option<DateTime<Utc>>,
    pub(super) origin: Option<String>,
    locations: Vec<Folder>,
    #[serde(default)]
    is_scratch: bool,
    #[serde(default)]
    is_bot: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Folder {
    id: Option<String>,
    project_id: Option<String>,
    server_id: Option<String>,
    created_at: Option<String>,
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

    pub(crate) fn folder_id(&self) -> Option<&str> {
        self.folder()?.id.as_deref()
    }

    pub fn repository(&self) -> Option<&str> {
        self.repo_key
            .as_deref()
            .filter(|key| !key.trim().is_empty())
    }

    pub fn remote(&self) -> Option<&str> {
        self.repo_url.as_ref()?.matching_url(self.repository()?)
    }

    pub fn belongs_to(&self, machine: &str) -> bool {
        self.machine().is_none_or(|id| id == machine)
    }

    pub fn same_checkout(&self, other: &Self) -> bool {
        self.machine() == other.machine() && self.id.eq_ignore_ascii_case(&other.id)
    }

    pub fn verified_checkout(&self) -> bool {
        self.is_git() && self.verified_folder()
    }

    pub fn can_publish(&self) -> bool {
        self.repo_key.is_none() && self.repo_url.is_none() && self.verified_folder()
    }

    fn verified_folder(&self) -> bool {
        let [folder] = self.locations.as_slice() else {
            return false;
        };
        self.available()
            && folder.is_git_repository.is_some()
            && valid_id(&self.id)
            && self.created_at.is_some()
            && folder.server_id.as_deref().is_some_and(valid_id)
            && folder.id.as_deref().is_some_and(valid_id)
            && folder
                .project_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(&self.id))
            && !folder.folder_path.contains(char::is_control)
            && !self
                .repo_url
                .as_ref()
                .zip(self.repository())
                .is_some_and(|(remote, key)| remote.conflicts(key))
    }

    pub fn same_project(&self, other: &Self) -> bool {
        self.id == other.id
            && self.name == other.name
            && self.created_at == other.created_at
            && self.origin == other.origin
            && self.locations == other.locations
            && self.repo_key == other.repo_key
            && self.repo_url == other.repo_url
            && self.is_scratch == other.is_scratch
            && self.is_bot == other.is_bot
    }

    pub fn same_registration(&self, other: &Self) -> bool {
        self.same_checkout(other)
            && self.created_at == other.created_at
            && self.origin == other.origin
            && self.path() == other.path()
            && self
                .folder()
                .zip(other.folder())
                .is_some_and(|(a, b)| a.id == b.id && a.created_at == b.created_at)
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
        if self.locations.iter().any(|folder| {
            folder
                .server_id
                .as_deref()
                .is_some_and(|id| id != machine && id.eq_ignore_ascii_case(machine))
        }) {
            self.locations.clear();
            return;
        }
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
            if path.is_some() {
                ensure!(
                    valid_id(&self.id)
                        && matches!(self.locations.as_slice(), [folder]
                        if folder.server_id.as_deref() == Some(machine)
                        && folder.project_id.as_ref().is_none_or(|id| id.eq_ignore_ascii_case(&self.id))),
                    "Couldn’t verify this folder on the selected machine."
                );
            }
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
