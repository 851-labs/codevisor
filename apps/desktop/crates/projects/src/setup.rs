use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize};

use crate::{Selection, catalog::Project};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Location {
    #[default]
    ProjectDirectory,
    NewWorktree,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Base {
    pub remote: String,
    pub branch: String,
}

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

    pub fn base(&self) -> Option<&Base> {
        self.base.as_ref().or(self.project.worktree_base.as_ref())
    }

    pub fn base_label(&self) -> String {
        self.base()
            .map(Base::display)
            .unwrap_or_else(|| "origin/main".into())
    }

    pub fn pick_base(&mut self, base: Base) {
        if self.new_worktree() {
            self.base = (Some(&base) != self.project.worktree_base.as_ref()).then_some(base);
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
        let worktree_base = self.base.clone().filter(|_| self.new_worktree());
        let default_run_location =
            (self.location_changed() && self.remember).then_some(self.location);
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

    pub async fn save(&self, client: &Client, id: &str) -> Result<Project> {
        let project = client
            .patch::<Project>(&format!("/v1/projects/{}", segment(id)), self)
            .await?
            .selectable()?;
        ensure!(
            project.id.eq_ignore_ascii_case(id),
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
mod tests {
    use super::*;
    use serde_json::json;

    fn draft(git: Option<bool>, location: Option<Location>) -> Draft {
        Draft::new(
            serde_json::from_value(json!({
                "id":"proj", "name":"docs", "createdAt":"2026-01-01",
                "locations":[{ "folderPath":"/docs", "isGitRepository":git }],
                "worktreeBase": { "remote":"origin", "branch":"trunk" },
                "defaultRunLocation":location
            }))
            .unwrap(),
        )
    }

    fn release() -> Base {
        Base {
            remote: "upstream".into(),
            branch: "release/v2".into(),
        }
    }

    #[test]
    fn only_probed_repositories_can_inherit_a_worktree_preference() {
        for git in [Some(false), None] {
            let mut project = draft(git, Some(Location::NewWorktree));
            assert!(!project.selection().new_worktree);
            project.choose_location(Location::NewWorktree);
            project.pick_base(release());
            project.remember = true;
            assert!(!project.selection().new_worktree);
            assert!(project.changes().is_none());
        }
        let project = draft(Some(true), Some(Location::NewWorktree));
        assert!(project.selection().new_worktree);
        assert!(project.changes().is_none());
    }

    #[test]
    fn selecting_a_directory_discards_any_pending_worktree_edits() {
        let mut project = draft(Some(true), None);
        assert!(!project.selection().new_worktree);
        project.choose_location(Location::NewWorktree);
        assert!(project.selection().new_worktree);
        assert!(project.changes().is_none());
        project.pick_base(release());
        assert_eq!(
            serde_json::to_value(project.changes().unwrap()).unwrap(),
            json!({"worktreeBase":{"remote":"upstream","branch":"release/v2"}})
        );

        project.choose_location(Location::ProjectDirectory);
        assert_eq!(
            project.selection(),
            Selection {
                id: "proj".into(),
                name: "docs".into(),
                new_worktree: false
            }
        );
        assert!(project.changes().is_none());
    }

    #[test]
    fn reselecting_worktree_does_not_restore_abandoned_project_edits() {
        let mut project = draft(Some(true), None);
        project.choose_location(Location::NewWorktree);
        project.pick_base(release());
        project.remember = true;
        project.choose_location(Location::ProjectDirectory);
        project.choose_location(Location::NewWorktree);
        assert_eq!(project.base_label(), "origin/trunk");
        assert!(project.changes().is_none());
    }

    #[test]
    fn remembering_a_location_never_resets_the_base_branch() {
        let mut project = draft(Some(true), Some(Location::NewWorktree));
        project.choose_location(Location::ProjectDirectory);
        assert!(project.changes().is_none());
        project.remember = true;
        assert_eq!(
            serde_json::to_value(project.changes().unwrap()).unwrap(),
            json!({"defaultRunLocation":"projectDirectory"})
        );
    }
}
