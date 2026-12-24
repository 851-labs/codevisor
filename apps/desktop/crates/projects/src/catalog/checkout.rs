use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;

use super::{Session, remote};
use crate::{paths, routes::Route};

#[cfg(test)]
mod tests;

const CHANGED: &str = "The project changed or is unavailable. Choose the project again.";

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActiveCheckout {
    pub id: String,
    name: String,
    created_at: String,
    origin: Option<String>,
    repo_key: Option<String>,
    repo_url: Option<String>,
    locations: Vec<Location>,
    #[serde(default)]
    is_scratch: bool,
    #[serde(default)]
    is_bot: bool,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Location {
    id: String,
    project_id: String,
    server_id: String,
    created_at: Option<String>,
    folder_path: String,
    is_git_repository: Option<bool>,
}

impl ActiveCheckout {
    pub async fn load(composer: &Route, id: &str) -> Result<Self> {
        let machine = composer.id.as_deref().context(CHANGED)?;
        let projects = composer.verified().await?.get("/v1/projects").await?;
        let checkout = Self::select(projects, machine, id)?;
        if checkout.origin.as_deref() == Some("imported") {
            let sessions = composer
                .verified()
                .await?
                .get::<Vec<Session>>("/v1/sessions")
                .await?;
            ensure!(checkout.has_session(&sessions, machine), "{CHANGED}");
        }
        composer.verified().await?;
        Ok(checkout)
    }

    pub fn git_host(&self) -> Result<Option<String>> {
        let Some(url) = self.repo_url.as_deref() else {
            return Ok(None);
        };
        let Some(key) = remote::sign_in_key(url) else {
            return Ok(None);
        };
        ensure!(
            self.repo_key.as_ref().is_none_or(|value| value == &key),
            "{CHANGED}"
        );
        Ok(key.split_once('/').map(|(host, _)| host.to_owned()))
    }

    fn select(projects: Vec<Self>, machine: &str, id: &str) -> Result<Self> {
        let mut matches = projects
            .into_iter()
            .filter(|p| p.id.eq_ignore_ascii_case(id));
        let mut project = matches.next().context(CHANGED)?;
        ensure!(
            matches.next().is_none()
                && !matches!(id.trim(), "" | "." | "..")
                && !id.contains(char::is_whitespace)
                && !id.contains(['/', '\\', '|'])
                && !id.contains(char::is_control)
                && !project.is_scratch
                && !project.is_bot,
            "{CHANGED}"
        );
        project
            .locations
            .retain(|location| location.server_id.eq_ignore_ascii_case(machine));
        let [location] = project.locations.as_slice() else {
            anyhow::bail!(CHANGED);
        };
        ensure!(
            location.server_id == machine
                && location.project_id.eq_ignore_ascii_case(id)
                && location.is_git_repository == Some(true)
                && !location.id.trim().is_empty()
                && !location.folder_path.contains(char::is_control)
                && paths::folder_key(&location.folder_path).is_some(),
            "{CHANGED}"
        );
        Ok(project)
    }

    fn has_session(&self, sessions: &[Session], machine: &str) -> bool {
        sessions.iter().any(|session| {
            session.server_id.as_deref() == Some(machine)
                && session.project_id.eq_ignore_ascii_case(&self.id)
        })
    }
}
