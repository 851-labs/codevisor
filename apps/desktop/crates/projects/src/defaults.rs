use crate::routes::{Routes, valid_id};
use anyhow::{Result, ensure};
use desktop_core::{
    Client,
    navigation::{DefaultChange, Machine, Project, WorktreeBase},
    segment,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkout {
    pub id: String,
    pub repository: String,
    pub folder: String,
    pub path: String,
    created: String,
    base: Option<WorktreeBase>,
    location: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Apply,
    Done,
    Conflict,
}

fn valid(text: &str) -> bool {
    !text.is_empty() && text.trim() == text && !text.contains(char::is_control)
}

impl Checkout {
    pub fn collect(server: &str, projects: &[Project]) -> Vec<Self> {
        let mut seen = HashSet::new();
        let mut duplicates = HashSet::new();
        for project in projects {
            let key = project.id.to_ascii_lowercase();
            if !seen.insert(key.clone()) {
                duplicates.insert(key);
            }
        }
        let mut checkouts = projects
            .iter()
            .filter(|project| !duplicates.contains(&project.id.to_ascii_lowercase()))
            .filter_map(|project| Self::capture(server, project))
            .collect::<Vec<_>>();
        checkouts.sort_by(|a, b| a.id.cmp(&b.id));
        checkouts
    }

    fn capture(server: &str, project: &Project) -> Option<Self> {
        let [folder] = project.locations.as_slice() else {
            return None;
        };
        let repository = project.repo_key.as_deref()?;
        if project.is_scratch
            || project.is_bot
            || !folder.is_git_repository
            || folder.server_id != server
            || folder.project_id != project.id
            || !valid_id(&project.id)
            || !valid_id(&folder.id)
            || !valid(&folder.folder_path)
            || !valid(&project.created_at)
            || !valid(repository)
            || !repository
                .split_once('/')
                .is_some_and(|(host, path)| valid(host) && valid(path))
            || repository.contains(['@', '?', '#', '\\'])
            || repository.contains("://")
        {
            return None;
        }
        Some(Self {
            id: project.id.clone(),
            repository: repository.to_owned(),
            folder: folder.id.clone(),
            path: folder.folder_path.clone(),
            created: project.created_at.clone(),
            base: project.worktree_base.clone(),
            location: project.default_run_location.clone(),
        })
    }

    pub fn matches(&self, other: &Self) -> bool {
        self.id == other.id
            && self.repository == other.repository
            && self.folder == other.folder
            && self.path == other.path
            && self.created == other.created
    }

    pub fn review(&self, current: &Self, change: &DefaultChange) -> Decision {
        if !self.matches(current) {
            return Decision::Conflict;
        }
        let (saved, unchanged) = match change {
            DefaultChange::WorktreeBase(base) => {
                if base
                    .as_ref()
                    .is_some_and(|base| !valid(&base.remote) || !valid(&base.branch))
                {
                    return Decision::Conflict;
                }
                (&current.base == base, current.base == self.base)
            }
            DefaultChange::DefaultRunLocation(value) => {
                if !matches!(value.as_str(), "projectDirectory" | "newWorktree") {
                    return Decision::Conflict;
                }
                (
                    current.location.as_ref() == Some(value),
                    current.location == self.location,
                )
            }
        };
        if saved {
            Decision::Done
        } else if unchanged {
            Decision::Apply
        } else {
            Decision::Conflict
        }
    }

    fn verified(&self, server: &str, current: &crate::catalog::Project) -> Option<Self> {
        if !current.verified_checkout()
            || current.machine() != Some(server)
            || current.id != self.id
            || current.folder_id() != Some(&self.folder)
            || current.path() != self.path
            || current.repository() != Some(&self.repository)
            || current.created_at != crate::catalog::created(&self.created)
        {
            return None;
        }
        Some(Self {
            base: current.worktree_base.as_ref().map(|b| WorktreeBase {
                remote: b.remote.clone(),
                branch: b.branch.clone(),
            }),
            location: current.default_run_location.map(|l| l.key().to_owned()),
            ..self.clone()
        })
    }

    async fn refreshed(&self, client: &Client, server: &str) -> Result<Option<Self>> {
        let catalog = crate::catalog::Catalog::load_projects(client, server).await?;
        Ok(catalog
            .project(&self.id)
            .and_then(|current| self.verified(server, current)))
    }
}

pub type Endpoint = (Machine, Client);

pub async fn deliver(
    source: Endpoint,
    from: Checkout,
    target: Endpoint,
    to: Checkout,
    change: DefaultChange,
) -> Result<Decision> {
    let origin = source.0.id.clone();
    let server = target.0.id.clone();
    ensure!(
        from.repository == to.repository && source.1.connection_id() != target.1.connection_id(),
        "The project destinations changed."
    );
    let (routes, destination) = Routes::pinned_pair(source, target)?;
    routes.current.verify_transfer_to(&destination).await?;
    let (source, target) = tokio::try_join!(
        from.refreshed(routes.current.checked()?, &origin),
        to.refreshed(destination.checked()?, &server)
    )?;
    let (Some(source), Some(target)) = (source, target) else {
        return Ok(Decision::Conflict);
    };
    let review = to.review(&target, &change);
    if review != Decision::Apply {
        return Ok(review);
    }
    if from.review(&source, &change) != Decision::Done {
        return Ok(Decision::Conflict);
    }
    routes.current.verify_transfer_to(&destination).await?;
    let path = format!("/v1/projects/{}", segment(&to.id));
    let saved = destination
        .checked()?
        .patch::<Project>(&path, &change)
        .await?;
    let saved = Checkout::capture(&server, &saved);
    ensure!(
        saved.is_some_and(|row| to.review(&row, &change) == Decision::Done),
        "The checkout did not confirm the change."
    );
    Ok(Decision::Done)
}

#[cfg(test)]
mod tests;
