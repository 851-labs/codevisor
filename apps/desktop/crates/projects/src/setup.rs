use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

use crate::{
    Selection,
    catalog::{Catalog, Project},
    paths,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Location {
    #[default]
    ProjectDirectory,
    NewWorktree,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub(crate) struct Base {
    pub remote: String,
    pub branch: String,
}

static LEGACY_BASE: LazyLock<Base> = LazyLock::new(|| Base {
    remote: "origin".into(),
    branch: "main".into(),
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Branch {
    #[serde(flatten)]
    pub base: Base,
    pub is_default: bool,
}

pub(crate) struct Draft {
    pub project: Project,
    pub location: Location,
    pub remember: bool,
    base: Option<Base>,
    linked: Vec<Project>,
}

/// Only explicitly confirmed project settings go on the wire. In particular,
/// an omitted key preserves the server value, whereas null would reset it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Changes {
    #[serde(skip_serializing_if = "Option::is_none")]
    worktree_base: Option<Base>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_run_location: Option<Location>,
}

impl Base {
    pub fn display(&self) -> String {
        format!("{}/{}", self.remote, self.branch)
    }
}

impl Draft {
    pub fn for_selection(catalog: &Catalog, selection: &Selection) -> Result<Self> {
        let project = catalog
            .project(&selection.id)
            .ok_or_else(|| anyhow::anyhow!("Project unavailable on this machine."))?;
        ensure!(
            project.is_git(),
            "This project is no longer a Git repository."
        );
        let mut draft = Self::new(project.clone());
        draft.choose_location(if selection.new_worktree {
            Location::NewWorktree
        } else {
            Location::ProjectDirectory
        });
        Ok(draft)
    }

    pub fn new(project: Project) -> Self {
        let location = if project.is_git() {
            project.default_run_location.unwrap_or_default()
        } else {
            Location::ProjectDirectory
        };
        Self {
            project,
            location,
            remember: false,
            base: None,
            linked: Vec::new(),
        }
    }

    pub fn link(&mut self, catalog: &Catalog) {
        self.linked = catalog.linked(&self.project);
    }

    pub fn branch_checkouts(&self) -> Vec<String> {
        let mut projects: Vec<_> = std::iter::once(&self.project)
            .chain(&self.linked)
            .filter(|p| p.is_git())
            .collect();
        projects.sort_by(|a, b| a.member_order(b));
        projects.into_iter().map(|p| p.id.clone()).collect()
    }

    pub fn record(&mut self, updated: Project) {
        if let Some(entry) = std::iter::once(&mut self.project)
            .chain(&mut self.linked)
            .find(|entry| entry.id.eq_ignore_ascii_case(&updated.id))
        {
            *entry = updated;
        }
    }

    pub fn choose_location(&mut self, location: Location) {
        if self.location != location {
            self.base = None;
            self.remember = false;
            self.location = location;
        }
    }

    pub fn new_worktree(&self) -> bool {
        self.project.is_git() && self.location == Location::NewWorktree
    }

    pub fn location_changed(&self) -> bool {
        self.project.is_git()
            && self.location != self.project.default_run_location.unwrap_or_default()
    }

    pub fn base(&self) -> &Base {
        self.base
            .as_ref()
            .or(self.project.worktree_base.as_ref())
            .unwrap_or(&LEGACY_BASE)
    }

    pub fn base_label(&self) -> String {
        self.base().display()
    }

    pub fn pick_base(&mut self, base: Base) {
        if self.new_worktree() {
            let saved = self.project.worktree_base.as_ref().unwrap_or(&LEGACY_BASE);
            self.base = (&base != saved).then_some(base);
        }
    }

    pub fn selection(&self) -> Selection {
        Selection {
            id: self.project.id.clone(),
            name: self.project.name.clone(),
            new_worktree: self.new_worktree(),
        }
    }

    pub fn changes(&self) -> Option<Changes> {
        self.next_update().map(|(_, changes)| changes)
    }

    pub fn next_update(&self) -> Option<(&Project, Changes)> {
        std::iter::once(&self.project)
            .chain(&self.linked)
            .find_map(|project| self.changes_for(project).map(|changes| (project, changes)))
    }

    fn changes_for(&self, project: &Project) -> Option<Changes> {
        if !self.project.is_git() || !project.is_git() {
            return None;
        }
        let worktree_base = self
            .base
            .clone()
            .filter(|base| self.new_worktree() && Some(base) != project.worktree_base.as_ref());
        let remember = self.remember && Some(self.location) != project.default_run_location;
        let default_run_location = remember.then_some(self.location);
        if worktree_base.is_none() && default_run_location.is_none() {
            return None;
        }
        Some(Changes {
            worktree_base,
            default_run_location,
        })
    }
}

pub(crate) async fn branches(client: &Client, id: &str) -> Result<Vec<Branch>> {
    client
        .get(&format!("/v1/projects/{}/git/branches", segment(id)))
        .await
}

impl Changes {
    pub fn changes_base(&self) -> bool {
        self.worktree_base.is_some()
    }

    pub async fn save(&self, client: &Client, original: &Project) -> Result<Project> {
        let project = client
            .patch::<Project>(&format!("/v1/projects/{}", segment(&original.id)), self)
            .await?;
        self.validate(original, project)
    }

    fn validate(&self, original: &Project, mut project: Project) -> Result<Project> {
        if let Some(machine) = original.machine() {
            project.on_machine(machine);
        }
        let project = project.selectable()?;
        ensure!(
            project.id.eq_ignore_ascii_case(&original.id)
                && paths::same_folder(project.path(), original.path()),
            "The server returned a different project."
        );
        ensure!(
            self.worktree_base.is_none() || self.worktree_base == project.worktree_base,
            "The base branch was not saved."
        );
        ensure!(
            self.default_run_location.is_none()
                || self.default_run_location == project.default_run_location,
            "The run location was not saved."
        );
        Ok(project)
    }
}

#[cfg(test)]
mod tests;
