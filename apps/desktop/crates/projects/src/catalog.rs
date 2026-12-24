mod checkout;
mod project;
mod remote;

pub(crate) use checkout::ActiveCheckout;
pub(crate) use project::Project;
use project::folder_keys;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

use anyhow::{Result, ensure};
use chrono::{DateTime, NaiveDate, Utc};
use desktop_core::Client;
use serde::{Deserialize, Deserializer};
use serde_json::json;

use crate::{paths, routes::Route};

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    server_id: Option<String>,
    project_id: String,
    #[serde(deserialize_with = "date")]
    created_at: Option<DateTime<Utc>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    server_id: Option<String>,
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
    peers: Vec<Project>,
    registered: HashSet<String>,
}

const OPTIONAL_DATA_TIMEOUT: Duration = Duration::from_secs(3);

impl Catalog {
    pub async fn load_route(route: &Route, ordered: bool) -> Result<Self> {
        let client = route.verified().await?;
        let machine = route.id.as_deref();
        if let (Some(id), false) = (machine, ordered) {
            return Self::load_projects(client, id).await;
        }
        Self::load(client, machine).await
    }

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
        let mut workspaces = recency.ok().and_then(Result::ok).unwrap_or_default();
        workspaces.retain(|w| belongs_to(machine, w.server_id.as_deref()));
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
        for project in &mut projects {
            project.last_workspace = latest.get(&project.id.to_ascii_lowercase()).copied();
        }
        projects.sort_by_key(|p| std::cmp::Reverse((p.last_workspace, p.created_at)));

        Self {
            projects,
            peers: Vec::new(),
            registered,
        }
    }

    pub fn include_peer(&mut self, machine: &str, peer: Self) {
        self.peers
            .extend(peer.projects.into_iter().filter(|project| {
                project.machine() == Some(machine)
                    && project.is_git()
                    && project.repository().is_some()
            }));
    }

    pub fn clear_peers(&mut self) {
        self.peers.clear();
    }

    pub fn checkout(&self, machine: &str, repository: &str) -> Option<&Project> {
        self.projects
            .iter()
            .filter(|project| {
                project.machine() == Some(machine)
                    && project.is_git()
                    && project.repository() == Some(repository)
            })
            .min_by(|a, b| a.member_order(b))
    }

    pub fn for_picker(&self) -> Vec<&Project> {
        let mut projects: Vec<_> = self.projects.iter().chain(&self.peers).collect();
        if !self.peers.is_empty() {
            projects.sort_by_key(|p| std::cmp::Reverse((p.last_workspace, p.created_at)));
        }
        projects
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
            let last_workspace = entry.last_workspace;
            entry.clone_from(project);
            entry.last_workspace = last_workspace;
        }
    }

    pub fn adopt(&mut self, project: &Project) -> bool {
        let added = self.project(&project.id).is_none() && self.at_path(project.path()).is_none();
        self.registered.extend(folder_keys(project));
        self.projects
            .retain(|p| !p.id.eq_ignore_ascii_case(&project.id));
        self.projects.insert(0, project.clone());
        added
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
        let mut sessions = tokio::time::timeout(
            OPTIONAL_DATA_TIMEOUT,
            client.get::<Vec<Session>>("/v1/sessions"),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
        sessions.retain(|s| belongs_to(machine, s.server_id.as_deref()));
        filter_imports(&mut projects, sessions);
    }
    Ok(projects)
}

fn belongs_to(machine: Option<&str>, server: Option<&str>) -> bool {
    machine
        .zip(server)
        .is_none_or(|(machine, server)| machine == server)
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
