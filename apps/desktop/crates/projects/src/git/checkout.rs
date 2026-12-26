use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;

use super::{api, publish::Publish};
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
    Publish(Box<Publish>),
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
    folder_id: Option<String>,
    created_at: Option<chrono::DateTime<chrono::Utc>>,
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
        ensure!(
            missing.can_setup(),
            "Choose this project again on its original machine."
        );
        if let Some(folder) = &missing.source {
            let source = routes
                .peers()
                .into_iter()
                .find(|peer| folder.owns(peer))
                .context("Reconnect the original machine to set up this project.")?;
            let mut matches = catalog
                .for_picker()
                .into_iter()
                .filter(|project| folder.matches(project));
            let project = matches
                .next()
                .context("The original folder is unavailable. Choose the project again.")?;
            ensure!(matches.next().is_none(), "The source project is ambiguous.");
            return if project.can_publish() {
                Ok(Self::Publish(Box::new(Publish::new(
                    source,
                    target.clone(),
                    project.clone(),
                ))))
            } else {
                Ok(Self::Clone(Destination::from_folder(
                    &source, target, project,
                )?))
            };
        }
        if let Some(project) = catalog.checkout(&missing.machine_id, &missing.repo_key)? {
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
        let mut plan = Plan::new(source, project, &members[0].name, url)?;
        plan.worktree_base = members.iter().find_map(|p| p.worktree_base.clone());
        plan.default_run_location = members.iter().find_map(|p| p.default_run_location);
        Ok(Self::Clone(Destination {
            route: target.clone(),
            plan: Some(plan),
        }))
    }
}

impl Destination {
    pub(super) fn from_folder(source: &Route, target: &Route, project: &Project) -> Result<Self> {
        source.checked()?;
        target.checked()?;
        ensure!(
            project.verified_checkout() && project.machine() == source.server_id(),
            "The source checkout changed. Reopen project setup."
        );
        let url = project
            .remote()
            .context("The source project has no usable remote.")?;
        let plan = Plan::new(source, project, &project.name, url)?;
        Ok(Self {
            route: target.clone(),
            plan: Some(plan),
        })
    }
}

impl Plan {
    fn new(source: &Route, project: &Project, name: &str, url: &str) -> Result<Self> {
        Ok(Self {
            source: source.clone(),
            source_id: project.id.clone(),
            folder: project.path().to_owned(),
            folder_id: project.folder_id().map(str::to_owned),
            created_at: project.created_at,
            repository: project
                .repository()
                .context("Missing Git repository.")?
                .to_owned(),
            name: folder_name(name, url)?,
            url: url.to_owned(),
            worktree_base: project.worktree_base.clone(),
            default_run_location: project.default_run_location,
        })
    }
    fn matches_source(&self, project: &Project) -> bool {
        project.id.eq_ignore_ascii_case(&self.source_id)
            && project.machine() == self.source.id.as_deref()
            && project.path() == self.folder
            && project.folder_id() == self.folder_id.as_deref()
            && project.created_at == self.created_at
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
