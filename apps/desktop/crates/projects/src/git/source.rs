mod files;
#[cfg(test)]
mod tests;

use super::{
    api::CloneRequest,
    checkout::{Destination, Plan},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{ConnectionId, segment};
use files::{CHANGED, Content, Snapshot};
use reqwest::{Method, RequestBuilder};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{sync::Arc, time::Duration};

const UNAVAILABLE: &str =
    "Couldn’t confirm the source and destination. Check Git access again before copying files.";
const READ_FAILED: &str =
    "Couldn’t read the selected env files. Check Git access again or clone without them.";
const METADATA_LIMIT: usize = 1024 * 1024;
const BODY_LIMIT: usize = 16 * 1024 * 1024;

pub(super) struct Review {
    from: ConnectionId,
    to: ConnectionId,
    pub snapshot: Arc<Snapshot>,
    copy: bool,
}

impl Review {
    fn new(from: ConnectionId, to: ConnectionId, snapshot: Snapshot) -> Self {
        Self {
            from,
            to,
            snapshot: Arc::new(snapshot),
            copy: false,
        }
    }

    pub fn approval(&self) -> bool {
        self.copy
    }

    pub fn set_copy(&mut self, shown: &Arc<Snapshot>, copy: bool) {
        if Arc::ptr_eq(&self.snapshot, shown) {
            self.copy = copy && shown.fits() && !shown.env_files.is_empty();
        }
    }

    fn check<'a>(&self, target: &'a Destination, request: &CloneRequest) -> Result<&'a Plan> {
        let plan = self.plan(target)?;
        ensure!(request.url == plan.url, "{UNAVAILABLE}");
        Ok(plan)
    }

    pub(super) fn ready_for_send(&self, target: &Destination) -> bool {
        self.snapshot.env_files.is_empty() && self.plan(target).is_ok()
    }

    fn plan<'a>(&self, target: &'a Destination) -> Result<&'a Plan> {
        target.checked()?;
        let plan = target.plan.as_ref().context(UNAVAILABLE)?;
        ensure!(
            self.from == plan.source.client.connection_id()
                && self.to == target.route.client.connection_id()
                && self.snapshot.matches(&plan.source_id, &plan.folder),
            "{UNAVAILABLE}"
        );
        Ok(plan)
    }

    async fn contents(&self, target: &Destination, plan: &Plan) -> Result<Vec<Content>> {
        #[derive(Serialize)]
        struct Selection<'a> {
            paths: Vec<&'a str>,
        }
        #[derive(Deserialize)]
        struct Reply {
            files: Vec<Content>,
        }

        let current = inspect(target, plan).await?;
        ensure!(&current == self.snapshot.as_ref(), "{CHANGED}");
        let selection = Selection {
            paths: current
                .env_files
                .iter()
                .map(|file| file.path.as_str())
                .collect(),
        };
        target.checked()?;
        let path = format!("/v1/projects/{}/env-files/read", segment(&plan.source_id));
        let request = plan
            .source
            .checked()?
            .request(Method::POST, &path)?
            .json(&selection);
        let mut reply: Reply = read(request, BODY_LIMIT)
            .await
            .map_err(|_| anyhow::anyhow!(READ_FAILED))?;
        current.check_contents(&mut reply.files)?;
        target.checked()?;
        plan.verify().await?;
        plan.source.verify_transfer_to(&target.route).await?;
        target.checked()?;
        Ok(reply.files)
    }
}

pub(super) async fn review(target: &Destination) -> Option<Box<Review>> {
    let plan = target.plan.as_ref()?;
    let source = tokio::time::timeout(Duration::from_secs(12), inspect(target, plan))
        .await
        .ok()?
        .ok()?;
    Some(Box::new(Review::new(
        plan.source.client.connection_id(),
        target.route.client.connection_id(),
        source,
    )))
}

async fn inspect(target: &Destination, plan: &Plan) -> Result<Snapshot> {
    plan.source.verify_transfer_to(&target.route).await?;
    let snapshot = snapshot(&plan.source, &plan.source_id).await?;
    target.checked()?;
    snapshot.checked(&plan.source_id, &plan.folder)
}

pub(super) async fn needs_initial_commit(
    source: &crate::routes::Route,
    project: &crate::catalog::Project,
) -> Result<bool> {
    let snapshot = snapshot(source, &project.id).await?;
    ensure!(
        snapshot.matches(&project.id, project.path()),
        "The project folder changed."
    );
    snapshot
        .needs_initial_commit
        .context("Update the original machine to review Git setup.")
}

async fn snapshot(source: &crate::routes::Route, id: &str) -> Result<Snapshot> {
    let path = format!("/v1/projects/{}/setup-source", segment(id));
    let request = source.checked()?.request(Method::GET, &path)?;
    let snapshot: Snapshot = read(request, METADATA_LIMIT)
        .await
        .map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
    source.checked()?;
    Ok(snapshot)
}

async fn read<T: DeserializeOwned>(request: RequestBuilder, limit: usize) -> Result<T> {
    let mut response = request.timeout(Duration::from_secs(20)).send().await?;
    ensure!(
        response.status().is_success()
            && response
                .content_length()
                .is_none_or(|len| len <= limit as u64),
        "{READ_FAILED}"
    );
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(chunk.len() <= limit - data.len(), "{READ_FAILED}");
        data.extend_from_slice(&chunk);
    }
    Ok(serde_json::from_slice(&data)?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Payload<'a> {
    #[serde(flatten)]
    request: &'a CloneRequest,
    #[serde(skip_serializing_if = "Option::is_none")]
    home_relative_path: Option<&'a str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    env_files: Vec<Content>,
}

pub(super) async fn post(
    target: &Destination,
    request: &CloneRequest,
    review: Option<&Review>,
) -> Result<RequestBuilder> {
    let mut payload = Payload {
        request,
        home_relative_path: None,
        env_files: Vec::new(),
    };
    if let Some(review) = review {
        let plan = review.check(target, request)?;
        if review.approval() {
            payload.env_files = review.contents(target, plan).await?;
        }
        payload.home_relative_path = review.snapshot.home_relative_path.as_deref();
    }
    Ok(target
        .checked()?
        .request(Method::POST, "/v1/projects/from-git?background=1")?
        .json(&payload))
}
