use super::Project;
use crate::{conversation::Bot, editor::Route};
use anyhow::{Result, ensure};
use desktop_projects::RepositoryAccess;
use std::collections::HashSet;

#[cfg(test)]
mod tests;

pub(crate) async fn verify_fork(source: &Route, bot: &Bot) -> Result<()> {
    repositories(source, bot).await?;
    Ok(())
}

pub(crate) async fn fork_access(
    source: &Route,
    bot: &Bot,
    target: &Route,
) -> Result<Option<RepositoryAccess>> {
    let originals = repositories(source, bot).await?;
    let existing = projects(target).await?;
    let selected = missing(&originals, &existing)
        .into_iter()
        .map(Project::checkout)
        .collect::<Result<Vec<_>>>()?;
    if !selected.is_empty()
        && let Some(access) =
            RepositoryAccess::check(source.clone(), target.clone(), selected).await?
    {
        return Ok(Some(access));
    }
    let current = repositories(source, bot).await?;
    for original in &originals {
        original.require_current(&current)?;
    }
    target.check()?;
    Ok(None)
}

async fn projects(route: &Route) -> Result<Vec<Project>> {
    let projects = route
        .verified()
        .await?
        .get::<Vec<Project>>("/v1/projects")
        .await?;
    route.check()?;
    Ok(projects
        .into_iter()
        .filter_map(|p| p.on_machine(route.id()))
        .collect())
}

async fn repositories(source: &Route, bot: &Bot) -> Result<Vec<Project>> {
    bot.require_machine(source.id())?;
    let selected = if bot.projects.is_empty() {
        source.verified().await?;
        Vec::new()
    } else {
        select(bot, &projects(source).await?)?
    };
    source.check()?;
    let current = source.client().get(&bot.path()).await?;
    source.check()?;
    bot.require_same_projects(&current)?;
    Ok(selected)
}

fn select(bot: &Bot, projects: &[Project]) -> Result<Vec<Project>> {
    let mut originals = Vec::with_capacity(bot.projects.len());
    for checkout in &bot.projects {
        let mut found = projects
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&checkout.project_id));
        let Some(project) = found
            .next()
            .filter(|p| p.eligible() && p.remote().is_some())
        else {
            anyhow::bail!(
                "{} needs a shareable Git remote before it can be forked to another machine.",
                checkout.folder_name
            );
        };
        ensure!(
            found.next().is_none(),
            "The source project is ambiguous. Refresh the bot."
        );
        originals.push(project.clone());
    }
    Ok(originals)
}

fn missing<'a>(originals: &'a [Project], destination: &[Project]) -> Vec<&'a Project> {
    let present: HashSet<_> = destination
        .iter()
        .filter(|project| project.eligible() && project.remote().is_some())
        .filter_map(Project::repository)
        .collect();
    let mut seen = HashSet::new();
    originals
        .iter()
        .filter(|project| {
            project
                .repository()
                .is_some_and(|key| !present.contains(key) && seen.insert(key))
        })
        .collect()
}
