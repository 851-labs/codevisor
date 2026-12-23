mod project;

pub(crate) use project::Project;
use project::folder_keys;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

use anyhow::{Result, ensure};
use chrono::{DateTime, NaiveDate, Utc};
use desktop_core::Client;
use serde::{Deserialize, Deserializer};
use serde_json::json;

use crate::paths;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    project_id: String,
    #[serde(deserialize_with = "date")]
    created_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    project_id: String,
}

#[derive(Deserialize, Clone)]
pub(crate) struct Recent {
    pub path: String,
    pub name: String,
}

#[derive(Default, Clone)]
pub(crate) struct Catalog {
    pub projects: Vec<Project>,
    registered: HashSet<String>,
}

const OPTIONAL_DATA_TIMEOUT: Duration = Duration::from_secs(3);

impl Catalog {
    pub async fn load_projects(client: &Client, machine: &str) -> Result<Self> {
        Ok(Self::ordered(
            active_projects(client, Some(machine)).await?,
            vec![],
        ))
    }

    pub async fn load(client: &Client, machine: Option<&str>) -> Result<Self> {
        let (projects, recency) = tokio::join!(
            active_projects(client, machine),
            tokio::time::timeout(
                OPTIONAL_DATA_TIMEOUT,
                client.get::<Vec<Workspace>>("/v1/workspaces")
            )
        );
        let workspaces = recency.ok().and_then(Result::ok).unwrap_or_default();
        Ok(Self::ordered(projects?, workspaces))
    }

    fn ordered(mut projects: Vec<Project>, workspaces: Vec<Workspace>) -> Self {
        let mut latest = HashMap::new();
        for workspace in workspaces {
            let Some(date) = workspace.created_at else {
                continue;
            };
            let entry = latest
                .entry(workspace.project_id.to_ascii_lowercase())
                .or_insert(date);
            *entry = date.max(*entry);
        }

        let registered = projects.iter().flat_map(folder_keys).collect();
        let mut seen = HashSet::new();
        projects.retain(|p| p.available() && seen.insert(p.id.to_ascii_lowercase()));
        projects.sort_by_cached_key(|p| {
            std::cmp::Reverse((
                latest.get(&p.id.to_ascii_lowercase()).copied(),
                p.created_at,
            ))
        });

        Self {
            projects,
            registered,
        }
    }

    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects
            .iter()
            .find(|project| project.id.eq_ignore_ascii_case(id))
    }

    pub fn at_path(&self, path: &str) -> Option<&Project> {
        let key = paths::folder_key(path)?;
        if !self.registered.contains(&key) {
            return None;
        }
        self.projects
            .iter()
            .find(|project| paths::same_folder(project.path(), path))
    }

    pub fn linked(&self, project: &Project) -> Vec<Project> {
        let Some(repo) = project.repository().filter(|_| project.is_git()) else {
            return Vec::new();
        };
        self.projects
            .iter()
            .filter(|other| {
                other.is_git()
                    && other.repository() == Some(repo)
                    && other.machine() == project.machine()
                    && !other.id.eq_ignore_ascii_case(&project.id)
            })
            .cloned()
            .collect()
    }

    pub fn update(&mut self, project: &Project) {
        if let Some(entry) = self
            .projects
            .iter_mut()
            .find(|p| p.id.eq_ignore_ascii_case(&project.id))
        {
            entry.clone_from(project);
        }
    }

    pub fn adopt(&mut self, project: &Project) {
        self.registered.extend(folder_keys(project));
        self.projects
            .retain(|p| !p.id.eq_ignore_ascii_case(&project.id));
        self.projects.insert(0, project.clone());
    }

    pub fn suggestions(&self, recent: &mut Vec<Recent>) {
        let mut seen = HashSet::new();
        recent.retain_mut(|item| {
            let Some(key) = paths::folder_key(&item.path) else {
                return false;
            };
            if item.name.trim().is_empty() {
                item.name = paths::leaf(&item.path).to_owned();
            }
            !self.registered.contains(&key) && seen.insert(key)
        });
    }
}

pub(crate) async fn recommendations(client: &Client) -> Result<Vec<Recent>> {
    client.get("/v1/projects/recommendations?limit=12").await
}

pub(crate) async fn resolve(client: &Client, machine: &str, id: &str) -> Result<Option<Project>> {
    let projects = client.get::<Vec<Project>>("/v1/projects").await?;
    let mut selected = projects.into_iter().find(|p| p.id.eq_ignore_ascii_case(id));
    if let Some(project) = &mut selected {
        project.on_machine(machine);
    }
    Ok(selected.filter(Project::available))
}

pub(crate) async fn add_folder(
    client: &Client,
    machine: Option<&str>,
    path: &str,
) -> Result<Project> {
    ensure!(
        paths::folder_key(path).is_some(),
        "Choose an absolute folder path."
    );
    client
        .post::<Project>("/v1/projects", &json!({ "folderPath": path }))
        .await?
        .added(machine, Some(path))
}

async fn active_projects(client: &Client, machine: Option<&str>) -> Result<Vec<Project>> {
    let mut projects = client.get::<Vec<Project>>("/v1/projects").await?;
    if let Some(machine) = machine {
        for project in &mut projects {
            project.on_machine(machine);
        }
    }
    if projects
        .iter()
        .any(|project| project.imported() && project.available())
    {
        let sessions = tokio::time::timeout(
            OPTIONAL_DATA_TIMEOUT,
            client.get::<Vec<Session>>("/v1/sessions"),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
        filter_imports(&mut projects, sessions);
    }
    Ok(projects)
}

fn filter_imports(projects: &mut Vec<Project>, sessions: Vec<Session>) {
    let active: HashSet<_> = sessions
        .into_iter()
        .map(|s| s.project_id.to_ascii_lowercase())
        .collect();
    projects
        .retain(|project| !project.imported() || active.contains(&project.id.to_ascii_lowercase()));
}

fn date<'de, D: Deserializer<'de>>(decoder: D) -> Result<Option<DateTime<Utc>>, D::Error> {
    let value = String::deserialize(decoder)?;
    Ok(value.parse().ok().or_else(|| {
        let date = value.parse::<NaiveDate>().ok()?;
        Some(date.and_hms_opt(0, 0, 0)?.and_utc())
    }))
}
