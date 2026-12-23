mod add;
mod clone;
mod folders;

pub(crate) use add::AddProject;

use crate::conversation::Bot;
use anyhow::Result;
use desktop_core::{Client, segment};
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
    #[serde(default)]
    is_bot: bool,
    #[serde(default)]
    is_scratch: bool,
    #[serde(skip)]
    inactive: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Location {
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
    pub async fn list(client: &Client) -> Result<Vec<Self>> {
        // Navigation has recency information, but only /projects probes Git eligibility.
        let (projects, activity) = tokio::try_join!(
            client.get::<Vec<Self>>("/v1/projects"),
            client.get::<Activity>("/v1/navigation")
        )?;
        Ok(activity.order(projects))
    }

    pub fn eligible(&self) -> bool {
        !self.is_scratch
            && !self.is_bot
            && !self.inactive
            && self
                .locations
                .iter()
                .any(|location| location.is_git_repository)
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
            project.inactive =
                project.origin == "imported" && !used.contains(&project.id.to_ascii_lowercase());
        }
        projects.sort_by_cached_key(|project| {
            let created = last
                .get(&project.id.to_ascii_lowercase())
                .copied()
                .unwrap_or_default();
            std::cmp::Reverse((created, project.created_at.clone()))
        });
        projects
    }
}

pub(crate) async fn change(client: &Client, bot: &str, project: &str, adding: bool) -> Result<Bot> {
    let path = format!("/v1/bots/{}/projects", segment(bot));
    if adding {
        client.post(&path, &json!({"projectId": project})).await
    } else {
        client.delete(&format!("{path}/{}", segment(project))).await
    }
}

#[cfg(test)]
mod tests;
