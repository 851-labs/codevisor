mod sheet;
#[cfg(test)]
mod tests;

use super::{
    api::{self, Check},
    checkout::Destination,
    source,
};
use crate::{
    catalog::{self, Project},
    routes::Route,
};
use anyhow::{Context as _, Result, bail, ensure};
use desktop_core::segment;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const CHANGED: &str = "The source project changed. Reopen setup to review it again.";
const UNKNOWN: &str =
    "Couldn’t verify the push. Check the repository and reopen setup before trying again.";
const INVALID: &str =
    "Use a Git repository URL without credentials, query parameters or fragments.";

#[derive(Clone)]
pub(crate) struct Publish {
    pub(super) source: Route,
    pub(super) destination: Route,
    pub(super) project: Project,
}

#[derive(Serialize)]
pub(super) struct Review {
    pub url: String,
    pub initialize: bool,
}

impl Review {
    fn repository(&self) -> Result<String> {
        let url = self.url.as_str();
        ensure!(
            !url.starts_with("file:") && !url.starts_with('/'),
            "Local paths aren’t shared between machines. Use a Git remote that both can reach."
        );
        ensure!(url.len() <= 1024, "{INVALID}");
        let key = catalog::repository(url).context(INVALID)?;
        let invisible = |c| matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200b}'..='\u{200f}'|'\u{feff}');
        ensure!(
            !url.split('/').any(|part| matches!(part, "." | "..")) && !url.contains(invisible),
            "{INVALID}"
        );
        Ok(key)
    }

    fn verify(&self, initialize: bool) -> Result<()> {
        ensure!(
            self.initialize == initialize,
            "The commit history changed. Review the push again."
        );
        self.repository()?;
        Ok(())
    }
}

impl Publish {
    pub(super) fn new(source: Route, destination: Route, project: Project) -> Self {
        Self {
            source,
            destination,
            project,
        }
    }

    pub(super) fn live(&self) -> bool {
        self.source.live() && self.destination.live()
    }

    fn matches(&self, actual: &Project) -> bool {
        actual.machine() == self.source.server_id()
            && actual.can_publish()
            && self.project.same_project(actual)
    }

    async fn inspect(&self) -> Result<bool> {
        self.source.verify_transfer_to(&self.destination).await?;
        let machine = self.source.server_id().context(CHANGED)?;
        let project = catalog::resolve(self.source.checked()?, machine, &self.project.id)
            .await?
            .context(CHANGED)?;
        ensure!(self.matches(&project), "{CHANGED}");
        let initial = source::needs_initial_commit(&self.source, &project).await?;
        ensure!(self.live(), "{CHANGED}");
        Ok(initial)
    }

    async fn review(&self, url: String) -> Result<(Review, Check)> {
        let mut review = Review {
            url,
            initialize: false,
        };
        review.repository()?;
        review.initialize = self.inspect().await?;
        let check = api::check(self.source.checked()?, &review.url)
            .await
            .map_err(|_| anyhow::anyhow!("Couldn’t check Git access on the original machine."))?;
        ensure!(self.live(), "{CHANGED}");
        Ok((review, check))
    }

    async fn push(&self, review: &Review) -> Result<Destination> {
        review.verify(self.inspect().await?)?;
        self.source.verify_transfer_to(&self.destination).await?;
        let path = format!("/v1/projects/{}/remote", segment(&self.project.id));
        let response = self
            .source
            .checked()?
            .request(Method::POST, &path)?
            .json(review)
            .timeout(Duration::from_secs(150))
            .send()
            .await
            .map_err(|_| anyhow::anyhow!(UNKNOWN))?;
        if !response.status().is_success() {
            #[derive(Deserialize)]
            struct Failure {
                code: Option<String>,
            }
            let code = response
                .json::<Failure>()
                .await
                .ok()
                .and_then(|value| value.code);
            bail!("{}", failure(code.as_deref()));
        }
        let project: Project = response
            .json()
            .await
            .map_err(|_| anyhow::anyhow!(UNKNOWN))?;
        self.accept(project, review)
    }

    fn accept(&self, project: Project, review: &Review) -> Result<Destination> {
        let key = review.repository()?;
        let project = project.added(self.source.server_id(), Some(self.project.path()))?;
        ensure!(
            self.live()
                && self.project.same_registration(&project)
                && project.verified_checkout()
                && project.remote() == Some(&review.url)
                && project.repository() == Some(&key),
            "{UNKNOWN}"
        );
        Destination::from_folder(&self.source, &self.destination, &project)
    }
}

fn failure(code: Option<&str>) -> &'static str {
    match code {
        Some("push_rejected") => {
            "Git rejected the push. Choose an empty repository and check your write access. Any local commit was kept."
        }
        Some("identity_missing") => {
            "Set your Git name and email on the original machine before creating an initial commit."
        }
        Some("already_exists") => {
            "The project already has a Git remote. Reopen setup to review it."
        }
        Some("auth_failed") => {
            "Git denied the push. Check write access on the original machine and try again."
        }
        Some("repo_not_found" | "invalid_url" | "disk_full") => api::guidance(code),
        _ => UNKNOWN,
    }
}
