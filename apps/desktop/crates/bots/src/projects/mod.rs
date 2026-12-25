mod add;
mod clone;
mod folders;
mod groups;

pub(crate) use add::{AddProject, Registered};
pub(crate) use clone::CloneRepository;
pub(crate) use groups::{Choice, Transfer, choices};

use crate::{conversation::Bot, editor::Route};
use anyhow::{Result, ensure};
use desktop_core::segment;
use serde::Deserialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub id: String,
    pub name: String,
    pub locations: Vec<Location>,
    created_at: String,
    origin: String,
    repo_key: Option<String>,
    repo_url: Option<desktop_projects::RepositoryRemote>,
    #[serde(skip)]
    last_workspace: String,
    #[serde(default)]
    is_bot: bool,
    #[serde(default)]
    is_scratch: bool,
    #[serde(skip)]
    inactive: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Location {
    #[serde(default)]
    id: String,
    #[serde(default)]
    server_id: String,
    #[serde(default)]
    project_id: String,
    pub folder_path: String,
    #[serde(default)]
    is_git_repository: bool,
}

#[derive(Deserialize)]
struct Activity {
    sessions: Vec<Session>,
    workspaces: Vec<Home>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    project_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Home {
    project_id: String,
    created_at: String,
}

impl Project {
    pub async fn list(route: &Route) -> Result<Vec<Self>> {
        route.verified().await?;
        Self::fetch(route).await
    }

    async fn fetch(route: &Route) -> Result<Vec<Self>> {
        let client = route.client();
        let (projects, activity) = tokio::try_join!(
            client.get::<Vec<Self>>("/v1/projects"),
            client.get::<Activity>("/v1/navigation")
        )?;
        route.check()?;
        let local = projects
            .into_iter()
            .filter_map(|p| p.on_machine(route.id()))
            .collect();
        Ok(activity.order(local))
    }

    fn on_machine(mut self, id: &str) -> Option<Self> {
        if matches!(self.id.trim(), "" | "." | "..") {
            return None;
        }
        self.locations.retain(|location| location.server_id == id);
        let first = self.locations.first()?;
        if !self.id.eq_ignore_ascii_case(&first.project_id) || first.folder_path.trim().is_empty() {
            return None;
        }
        Some(self)
    }

    fn registered(self, machine: &str, path: Option<&str>) -> Result<Self> {
        let Some(project) = self.on_machine(machine) else {
            anyhow::bail!("The server returned a project on a different machine.");
        };
        ensure!(
            project.active(),
            "This folder isn't available as a project."
        );
        if let Some(path) = path {
            ensure!(
                project
                    .locations
                    .first()
                    .is_some_and(|l| l.folder_path == path),
                "The server returned a different project folder."
            );
        }
        Ok(project)
    }

    fn active(&self) -> bool {
        !self.is_scratch && !self.is_bot && !self.inactive
    }

    fn repository(&self) -> Option<&str> {
        self.repo_key
            .as_deref()
            .filter(|key| !key.trim().is_empty())
    }

    fn recency(&self) -> (&str, &str) {
        (&self.last_workspace, &self.created_at)
    }

    pub fn eligible(&self) -> bool {
        self.active() && self.git_folder().is_some()
    }
}

impl Activity {
    fn order(self, mut projects: Vec<Project>) -> Vec<Project> {
        let used: HashSet<_> = self
            .sessions
            .iter()
            .map(|s| s.project_id.to_ascii_lowercase())
            .collect();
        let mut last = HashMap::new();
        for home in &self.workspaces {
            let date = last
                .entry(home.project_id.to_ascii_lowercase())
                .or_insert("");
            *date = (*date).max(home.created_at.as_str());
        }
        for project in &mut projects {
            let id = project.id.to_ascii_lowercase();
            project.inactive = project.origin == "imported" && !used.contains(&id);
            if let Some(created) = last.get(&id) {
                project.last_workspace = (*created).to_owned();
            }
        }
        projects.sort_by(|a, b| b.recency().cmp(&a.recency()));
        projects
    }
}

pub(crate) async fn verify_fork(source: &Route, bot: &Bot) -> Result<()> {
    bot.require_machine(source.id())?;
    let client = source.verified().await?;
    if !bot.projects.is_empty() {
        let projects: Vec<_> = client
            .get::<Vec<Project>>("/v1/projects")
            .await?
            .into_iter()
            .filter_map(|p| p.on_machine(source.id()))
            .collect();
        for checkout in &bot.projects {
            let mut found = projects
                .iter()
                .filter(|p| p.id.eq_ignore_ascii_case(&checkout.project_id));
            let remote = found
                .next()
                .filter(|p| p.eligible())
                .and_then(Project::remote);
            ensure!(
                remote.is_some() && found.next().is_none(),
                "{} needs a shareable Git remote before it can be forked to another machine.",
                checkout.folder_name
            );
        }
    }
    source.check()?;
    bot.require_same_projects(&client.get(&bot.path()).await?)
}

pub(crate) async fn change(
    route: &Route,
    bot: &Bot,
    project: &Project,
    adding: bool,
) -> Result<Bot> {
    bot.require_machine(route.id())?;
    ensure!(
        adding != bot.has_project(&project.id)
            && project
                .locations
                .first()
                .is_some_and(|location| location.server_id == route.id()),
        "This project doesn't match the reviewed bot and machine."
    );
    route.verify_target().await?;
    let bot_path = bot.path();
    let (projects, current) =
        tokio::try_join!(Project::fetch(route), route.client().get::<Bot>(&bot_path),)?;
    project.require_current(&projects)?;
    bot.require_same_projects(&current)?;
    let path = format!("{bot_path}/projects");
    let client = route.verified().await?;
    let updated: Bot = if adding {
        client
            .post(&path, &json!({"projectId": project.id}))
            .await?
    } else {
        client
            .delete(&format!("{path}/{}", segment(&project.id)))
            .await?
    };
    route.check()?;
    updated.require_machine(route.id())?;
    ensure!(
        updated.id == bot.id
            && updated.session_id == bot.session_id
            && updated.has_project(&project.id) == adding,
        "The bot's projects could not be confirmed. Reopen settings to refresh."
    );
    Ok(updated)
}

#[cfg(test)]
mod tests;
