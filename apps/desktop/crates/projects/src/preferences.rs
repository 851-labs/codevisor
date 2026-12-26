use std::collections::BTreeMap;

use gpui::Global;
use serde::{Deserialize, Serialize};

use crate::{
    Selection,
    catalog::{Catalog, Project},
    setup::Location,
};

pub(crate) const NO_PROJECT: &str = "no-project";

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default)]
pub struct ProjectPreferences {
    #[serde(rename = "composer.favoriteProjects")]
    pub favorites: Vec<String>,
    last: BTreeMap<String, Selection>,
    worktrees: BTreeMap<String, bool>,
}

impl Global for ProjectPreferences {}

impl ProjectPreferences {
    pub fn last_selection(&self, machine: &str) -> Option<&Selection> {
        self.last.get(machine)
    }

    pub(crate) fn toggle(&mut self, key: &str) {
        if self.favorites.iter().any(|item| item == key) {
            self.favorites.retain(|item| item != key);
        } else {
            self.favorites.push(key.to_owned());
        }
    }

    pub(crate) fn remember_selection(
        &mut self,
        machine: &str,
        selection: Option<&Selection>,
        catalog: &Catalog,
    ) {
        let Some(mut selection) = selection.cloned() else {
            self.last.remove(machine);
            return;
        };
        let Some(project) = catalog
            .project(&selection.id)
            .filter(|p| p.belongs_to(machine))
        else {
            return;
        };
        selection.new_worktree = project.is_git()
            && catalog.shared_location(project).map_or_else(
                || self.prefers_worktree(machine, project),
                |location| location == Location::NewWorktree,
            );
        self.remember_project(machine, selection);
    }

    pub fn remember_project(&mut self, machine: &str, default: Selection) {
        if !machine.trim().is_empty() && !default.id.trim().is_empty() {
            self.last.insert(machine.to_owned(), default);
        }
    }

    pub(crate) fn remember_checkout(
        &mut self,
        machine: &str,
        previous: Option<&Selection>,
        selection: &Selection,
        catalog: &Catalog,
    ) -> bool {
        if self.last_selection(machine) != previous {
            return false;
        }
        self.remember_selection(machine, Some(selection), catalog);
        self.last_selection(machine)
            .is_some_and(|current| current.id == selection.id)
    }

    pub(crate) fn remember_default(&mut self, project: &Project) {
        if !project.is_git() {
            return;
        }
        let (Some(machine), Some(location)) = (project.machine(), project.default_run_location)
        else {
            return;
        };
        let worktree = location == Location::NewWorktree;
        self.worktrees
            .insert(checkout_key(machine, &project.id), worktree);
        if let Some(previous) = self.last.get_mut(machine)
            && previous.id.eq_ignore_ascii_case(&project.id)
        {
            previous.new_worktree = worktree;
        }
    }

    pub(crate) fn prefers_worktree(&self, machine: &str, project: &Project) -> bool {
        if !project.is_git() || !project.belongs_to(machine) {
            return false;
        }
        if let Some(location) = project.default_run_location {
            return location == Location::NewWorktree;
        }
        self.saved_worktree(machine, &project.id, None)
    }

    pub fn saved_worktree(&self, machine: &str, project: &str, default: Option<&str>) -> bool {
        match default {
            Some("newWorktree") => return true,
            Some("projectDirectory") => return false,
            _ => {}
        }
        self.worktrees
            .get(&checkout_key(machine, project))
            .copied()
            .unwrap_or_default()
    }
}

pub(crate) fn group_key(machine: &str, project: &Project) -> String {
    match project.repository() {
        Some(repo) => format!("repo|{repo}"),
        None => checkout_key(machine, &project.id),
    }
}

fn checkout_key(machine: &str, id: &str) -> String {
    format!("project|{machine}|{}", id.to_ascii_uppercase())
}
