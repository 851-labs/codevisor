use std::collections::{HashMap, HashSet};
use std::time::Duration;

use anyhow::{Result, ensure};
use desktop_core::Client;
use serde::Deserialize;
use serde_json::json;

use crate::setup::{Base, Location};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Project {
    pub id: String,
    pub name: String,
    pub worktree_base: Option<Base>,
    pub default_run_location: Option<Location>,
    pub repo_key: Option<String>,
    created_at: String,
    locations: Vec<Folder>,
    #[serde(default)]
    is_scratch: bool,
    #[serde(default)]
    is_bot: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Folder {
    folder_path: String,
    is_git_repository: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    project_id: String,
    created_at: String,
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

impl Project {
    fn folder(&self) -> Option<&Folder> {
        self.locations
            .iter()
            .find(|location| location.is_git_repository.is_some())
            .or_else(|| self.locations.first())
    }

    pub fn is_git(&self) -> bool {
        self.folder().and_then(|folder| folder.is_git_repository) == Some(true)
    }

    pub fn path(&self) -> &str {
        self.folder().map_or("", |location| &location.folder_path)
    }

    fn available(&self) -> bool {
        !self.is_scratch && !self.is_bot && !self.path().is_empty() && !self.id.is_empty()
    }

    pub fn selectable(self) -> Result<Self> {
        ensure!(self.available(), "This folder is unavailable as a project.");
        Ok(self)
    }
}

impl Catalog {
    pub async fn load(client: &Client) -> Result<Self> {
        // Optional ordering data must not hold the project picker up on a slow server.
        let (projects, recency) = tokio::join!(
            client.get::<Vec<Project>>("/v1/projects"),
            tokio::time::timeout(
                Duration::from_secs(3),
                client.get::<Vec<Workspace>>("/v1/workspaces")
            )
        );
        let workspaces = recency.ok().and_then(Result::ok).unwrap_or_default();
        Ok(Self::ordered(projects?, workspaces))
    }

    fn ordered(mut projects: Vec<Project>, workspaces: Vec<Workspace>) -> Self {
        let mut latest = HashMap::<String, String>::new();
        for workspace in workspaces {
            let date = latest
                .entry(workspace.project_id.to_ascii_lowercase())
                .or_default();
            if workspace.created_at > *date {
                *date = workspace.created_at;
            }
        }

        let registered = projects
            .iter()
            .flat_map(|p| &p.locations)
            .map(|l| folder_key(&l.folder_path))
            .collect();
        projects.retain(Project::available);
        projects.sort_by_cached_key(|p| {
            std::cmp::Reverse((
                latest.get(&p.id.to_ascii_lowercase()).cloned(),
                p.created_at.clone(),
            ))
        });

        Self {
            projects,
            registered,
        }
    }

    pub fn adopt(&mut self, project: &Project) {
        self.registered.insert(folder_key(project.path()));
        self.projects
            .retain(|p| !p.id.eq_ignore_ascii_case(&project.id));
        self.projects.insert(0, project.clone());
    }

    pub fn suggestions(&self, recent: &mut Vec<Recent>) {
        let mut seen = HashSet::new();
        recent.retain(|item| {
            let path = folder_key(&item.path);
            !path.is_empty() && !self.registered.contains(&path) && seen.insert(path)
        });
    }
}

pub(crate) async fn recommendations(client: &Client) -> Result<Vec<Recent>> {
    client.get("/v1/projects/recommendations?limit=12").await
}

pub(crate) async fn add_folder(client: &Client, path: &str) -> Result<Project> {
    // Supplying a fresh id can replace the owner of an already registered folder.
    client
        .post::<Project>("/v1/projects", &json!({ "folderPath": path }))
        .await?
        .selectable()
}

pub(crate) fn is_windows(path: &str) -> bool {
    path.starts_with(r"\\")
        || matches!(
            path.as_bytes(),
            [b'a'..=b'z' | b'A'..=b'Z', b':', b'\\' | b'/', ..]
        )
}

fn folder_key(path: &str) -> String {
    if is_windows(path) {
        return path.replace('\\', "/").trim_end_matches('/').to_lowercase();
    }
    if path == "/" {
        return path.into();
    }
    path.trim_end_matches('/').into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_use_latest_workspace_creation_then_project_recency_and_hide_managed_folders() {
        let projects = serde_json::from_value(json!([
            { "id": "scratch", "name":"s", "isScratch":true, "createdAt":"2026-11-01", "locations":[{"folderPath":"/s"}] },
            { "id": "bot", "name":"b", "isBot":true, "createdAt":"2026-10-01", "locations":[{"folderPath":"/b"}] },
            { "id": "c", "name":"c", "createdAt":"2026-02-01", "locations":[{"folderPath":"/c"}] },
            { "id": "a", "name":"a", "createdAt":"2026-01-01", "locations":[{"folderPath":"/a"}] },
            { "id": "d", "name":"d", "createdAt":"2026-03-01", "locations":[{"folderPath":"/d"}] },
            { "id": "b", "name":"b", "createdAt":"2026-04-01", "locations":[{"folderPath":"/b2"}] }
        ])).unwrap();
        let workspaces = serde_json::from_value(json!([
            { "projectId":"A", "createdAt":"2026-07-01", "updatedAt":"2026-07-02" },
            { "projectId":"b", "createdAt":"2026-05-01", "updatedAt":"2026-09-02" },
            { "projectId":"a", "createdAt":"2026-02-01", "updatedAt":"2026-03-01" }
        ]))
        .unwrap();
        let catalog = Catalog::ordered(projects, workspaces);
        assert_eq!(
            catalog
                .projects
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            ["a", "b", "d", "c"]
        );
    }

    #[test]
    fn recent_folders_exclude_registered_paths_and_duplicates_on_the_server_platform() {
        let projects = serde_json::from_value(json!([
            { "id": "p", "name":"site", "createdAt":"2026-01-01", "locations":[
                {"folderPath":r"C:\src\site"}, {"folderPath":"/src/Site"}
            ] }
        ]))
        .unwrap();
        let catalog = Catalog::ordered(projects, vec![]);
        let mut recent: Vec<_> = [
            "c:/src/Site/",
            "/src/Site/",
            "/src/site",
            "/src/site/",
            "/other",
        ]
        .into_iter()
        .map(|path| Recent {
            path: path.into(),
            name: "site".into(),
        })
        .collect();
        catalog.suggestions(&mut recent);
        assert_eq!(
            recent.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(),
            ["/src/site", "/other"]
        );
    }
}
