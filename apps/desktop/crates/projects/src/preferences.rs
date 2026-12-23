use std::collections::BTreeMap;

use gpui::Global;
use serde::{Deserialize, Serialize};

use crate::{Selection, catalog::Project};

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

    pub(crate) fn remember(
        &mut self,
        machine: &str,
        selection: Option<&Selection>,
        remember_location: bool,
    ) {
        let Some(selection) = selection else {
            self.last.remove(machine);
            return;
        };
        if remember_location {
            self.worktrees
                .insert(checkout_key(machine, &selection.id), selection.new_worktree);
        }
        self.last.insert(machine.to_owned(), selection.clone());
    }

    pub(crate) fn prefers_worktree(&self, machine: &str, project: &Project) -> bool {
        if !project.is_git() {
            return false;
        }
        if let Some(location) = project.default_run_location {
            return location == crate::setup::Location::NewWorktree;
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
