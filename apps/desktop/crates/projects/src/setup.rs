mod save;

use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

use crate::{
    Selection,
    catalog::{Catalog, Project},
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Location {
    #[default]
    ProjectDirectory,
    NewWorktree,
}

impl Location {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::ProjectDirectory => "projectDirectory",
            Self::NewWorktree => "newWorktree",
        }
    }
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

#[derive(Clone)]
pub(crate) struct Draft {
    pub project: Box<Project>,
    pub location: Location,
    pub remember: bool,
    base: Option<Base>,
    linked: Vec<Project>,
}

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
        Ok(Self::restore(project, selection.new_worktree, catalog))
    }

    pub fn restore(project: &Project, new_worktree: bool, catalog: &Catalog) -> Self {
        let mut draft = Self::new(project.clone());
        draft.link(catalog);
        draft.choose_location(if new_worktree {
            Location::NewWorktree
        } else {
            Location::ProjectDirectory
        });
        draft
    }

    pub fn new(project: Project) -> Self {
        let location = if project.is_git() {
            project.default_run_location.unwrap_or_default()
        } else {
            Location::ProjectDirectory
        };
        Self {
            project: Box::new(project),
            location,
            remember: false,
            base: None,
            linked: Vec::new(),
        }
    }

    pub fn link(&mut self, catalog: &Catalog) {
        self.linked = catalog.linked(&self.project);
    }

    pub fn members(&self) -> impl Iterator<Item = &Project> {
        std::iter::once(self.project.as_ref()).chain(&self.linked)
    }

    pub fn branch_checkouts(&self) -> Vec<Project> {
        let mut projects: Vec<_> = self.members().filter(|p| p.is_git()).cloned().collect();
        projects.sort_by(Project::member_order);
        projects
    }

    pub fn record(&mut self, updated: Project) {
        if let Some(entry) = std::iter::once(self.project.as_mut())
            .chain(&mut self.linked)
            .find(|entry| entry.same_checkout(&updated))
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
            && self
                .members()
                .any(|project| project.default_run_location != Some(self.location))
    }

    fn shared_base(&self) -> Option<&Base> {
        self.members()
            .filter(|project| project.is_git() && project.worktree_base.is_some())
            .min_by(|a, b| a.member_order(b))
            .and_then(|project| project.worktree_base.as_ref())
    }

    pub fn base(&self) -> &Base {
        self.base
            .as_ref()
            .or_else(|| self.shared_base())
            .unwrap_or(&LEGACY_BASE)
    }

    pub fn base_label(&self) -> String {
        self.base().display()
    }

    pub fn pick_base(&mut self, base: Base) {
        if self.new_worktree() {
            self.base = Some(base);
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

    pub fn changes_base(&self) -> bool {
        self.new_worktree()
            && self.base.as_ref().is_some_and(|base| {
                self.members()
                    .any(|project| project.worktree_base.as_ref() != Some(base))
            })
    }

    pub fn next_update(&self) -> Option<(&Project, Changes)> {
        self.members()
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

#[cfg(test)]
mod tests;
