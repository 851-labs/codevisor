use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;

use super::api;
use crate::{
    MissingCheckout,
    catalog::{self, Catalog, Project},
    paths,
    routes::{Route, Routes},
    setup::{Base, Location},
};

#[cfg(test)]
mod tests;

pub(crate) enum Checkout {
    Existing(Project),
    Clone(Destination),
}

#[derive(Clone)]
pub(crate) struct Destination {
    pub(super) route: Route,
    pub(super) plan: Option<Plan>,
}

impl From<Route> for Destination {
    fn from(route: Route) -> Self {
        Self { route, plan: None }
    }
}

impl Destination {
    pub fn checked(&self) -> Result<&Client> {
        if let Some(plan) = &self.plan {
            plan.source.checked()?;
        }
        self.route.checked()
    }

    pub async fn verified(&self) -> Result<&Client> {
        self.checked()?;
        if let Some(plan) = &self.plan {
            plan.verify().await?;
        }
        self.route.verified().await?;
        self.checked()
    }

    pub fn accept(&self, project: Project) -> Result<Project> {
        self.checked()?;
        let machine = self.route.id.as_deref();
        let project = project.added(machine, None)?;
        if let Some(plan) = &self.plan {
            ensure!(
                project.machine() == machine
                    && project.is_git()
                    && project.repository() == Some(&plan.repository)
                    && project.remote().is_some(),
                "The destination did not return the requested Git repository."
            );
        }
        Ok(project)
    }
}

#[derive(Clone)]
pub(super) struct Plan {
    pub source: Route,
    pub name: String,
    pub url: String,
    pub worktree_base: Option<Base>,
    pub default_run_location: Option<Location>,
    pub(super) source_id: String,
    pub(super) folder: String,
    repository: String,
}

impl Checkout {
    pub fn resolve(missing: &MissingCheckout, catalog: &Catalog, routes: &Routes) -> Result<Self> {
        let target = &routes.current;
        target.checked()?;
        ensure!(
            target.id.as_deref() == Some(&missing.machine_id) && target.name.is_some(),
            "The destination machine changed."
        );
        if let Some(project) = catalog.checkout(&missing.machine_id, &missing.repo_key) {
            return Ok(Self::Existing(project.clone()));
        }

        let mut members = catalog.for_picker();
        members.retain(|p| p.is_git() && p.repository() == Some(missing.repo_key.as_str()));
        members.sort_by(|a, b| a.member_order(b));
        let peers = routes.peers();
        let (project, source, url) = members
            .iter()
            .copied()
            .find_map(|project| {
                let source = peers.iter().find(|peer| peer.id.as_deref() == project.machine())?;
                Some((project, source, project.remote()?))
            })
            .context("No connected machine has a usable Git remote for this project. Reconnect and try again.")?;
        let name = folder_name(&members[0].name, url)?;
        let plan = Plan {
            source: source.clone(),
            source_id: project.id.clone(),
            folder: project.path().to_owned(),
            repository: missing.repo_key.clone(),
            name,
            url: url.to_owned(),
            worktree_base: members.iter().find_map(|p| p.worktree_base.clone()),
            default_run_location: members.iter().find_map(|p| p.default_run_location),
        };
        Ok(Self::Clone(Destination {
            route: target.clone(),
            plan: Some(plan),
        }))
    }
}

impl Plan {
    fn matches_source(&self, project: &Project) -> bool {
        project.id.eq_ignore_ascii_case(&self.source_id)
            && project.machine() == self.source.id.as_deref()
            && project.path() == self.folder
            && project.is_git()
            && project.repository() == Some(&self.repository)
            && project.remote() == Some(&self.url)
    }

    pub async fn verify(&self) -> Result<()> {
        let machine = self
            .source
            .id
            .as_deref()
            .context("Missing source machine.")?;
        let client = self.source.verified().await?;
        let project = catalog::resolve(client, machine, &self.source_id).await?;
        self.source.checked()?;
        ensure!(
            project.is_some_and(|project| self.matches_source(&project)),
            "The source repository changed. Reopen project setup."
        );
        Ok(())
    }
}

fn folder_name(name: &str, remote: &str) -> Result<String> {
    let name = name.trim();
    if !name.is_empty() && paths::valid_windows_name(name) {
        return Ok(name.to_owned());
    }
    let derived = api::derived_name(remote);
    ensure!(
        !derived.is_empty() && paths::valid_windows_name(derived),
        "This repository needs a valid project folder name."
    );
    Ok(derived.to_owned())
}
