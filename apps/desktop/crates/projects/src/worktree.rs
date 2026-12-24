mod events;
#[cfg(test)]
mod tests;

use std::{fmt, sync::OnceLock, time::Duration};

use anyhow::{Result, bail, ensure};
use desktop_core::{Client, ServerError, segment};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use tokio::{sync::mpsc, time::sleep};

use crate::{Selection, paths};

pub async fn prepare(client: &Client, selection: &Selection, id: &str) -> Result<Option<String>> {
    Ok(prepare_worktree(client, selection, id)
        .await?
        .map(|tree| tree.name))
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct PreparedWorktree {
    pub name: String,
    pub path: String,
}

#[derive(Clone, PartialEq, Eq)]
pub struct WorktreeLog {
    pub stream: String,
    pub line: String,
}

pub struct WorktreeSetupFailure(String);

impl fmt::Debug for WorktreeSetupFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("WorktreeSetupFailure")
    }
}

impl fmt::Display for WorktreeSetupFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for WorktreeSetupFailure {}

pub async fn prepare_worktree(
    client: &Client,
    selection: &Selection,
    id: &str,
) -> Result<Option<PreparedWorktree>> {
    prepare_worktree_with_log(client, selection, id, WorktreeAttempt::New, |_| {}).await
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorktreeAttempt {
    New,
    Resume,
}

pub async fn prepare_worktree_with_log(
    client: &Client,
    selection: &Selection,
    id: &str,
    attempt: WorktreeAttempt,
    on_log: impl FnMut(WorktreeLog) + Send,
) -> Result<Option<PreparedWorktree>> {
    if !selection.new_worktree {
        return Ok(None);
    }
    ensure!(
        valid_id(id) && valid_id(&selection.id),
        "Missing or invalid worktree or project ID."
    );

    let job = Job {
        attempt,
        project: &selection.id,
        id,
    };
    events::follow(client, job, on_log).await.map(Some)
}

const RECHECK: Duration = Duration::from_secs(5);

#[derive(Clone, Copy)]
struct Job<'a> {
    attempt: WorktreeAttempt,
    project: &'a str,
    id: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Operation {
    Start,
    Status,
    Create,
}

struct Request<'a> {
    operation: Operation,
    path: String,
    id: &'a str,
}

impl<'a> Job<'a> {
    async fn follow<F: Future<Output = Result<Setup>>>(
        self,
        mut request: impl FnMut(Request<'a>) -> F,
        rechecks: &mut mpsc::Receiver<()>,
    ) -> Result<PreparedWorktree> {
        let mut operation = match self.attempt {
            WorktreeAttempt::New => Operation::Start,
            WorktreeAttempt::Resume => Operation::Status,
        };
        loop {
            match request(self.request(operation)).await {
                Ok(setup) => {
                    if let Some(checkout) = setup.outcome(self.project, self.id)? {
                        return Ok(checkout);
                    }
                }
                Err(error) if missing(&error) => {
                    operation = match operation {
                        Operation::Status => Operation::Start,
                        Operation::Start => Operation::Create,
                        Operation::Create => return Err(error),
                    };
                    continue;
                }
                Err(error) if operation != Operation::Create && connection_lost(&error) => {}
                Err(error) => return Err(error),
            }

            tokio::select! {
                Some(()) = rechecks.recv() => (),
                _ = sleep(RECHECK) => (),
            }
            operation = Operation::Status;
        }
    }

    fn request(self, operation: Operation) -> Request<'a> {
        let project = segment(self.project);
        let path = match operation {
            Operation::Start => format!("/v1/projects/{project}/worktree-setups"),
            Operation::Status => format!(
                "/v1/projects/{project}/worktree-setups/{}",
                segment(self.id)
            ),
            Operation::Create => format!("/v1/projects/{project}/worktrees"),
        };
        Request {
            operation,
            path,
            id: self.id,
        }
    }
}

impl Request<'_> {
    async fn send(self, client: &Client, origin: &OnceLock<events::Origin>) -> Result<Setup> {
        let setup = match self.operation {
            Operation::Status => client.get(&self.path).await?,
            Operation::Start => client.post(&self.path, &json!({"id":self.id})).await?,
            Operation::Create => {
                let worktree = client.post(&self.path, &json!({"id":self.id})).await?;
                Setup {
                    worktree_id: self.id.into(),
                    state: State::Completed { worktree },
                }
            }
        };
        if let Some(origin) = origin.get() {
            origin.validate(client, &setup)?;
        }
        Ok(setup)
    }
}

fn missing(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<ServerError>()
        .is_some_and(|e| e.status == StatusCode::NOT_FOUND)
}

fn connection_lost(error: &anyhow::Error) -> bool {
    if let Some(error) = error.downcast_ref::<reqwest::Error>() {
        return error.is_connect() || error.is_timeout() || error.is_body() || error.is_request();
    }
    error.downcast_ref::<std::io::Error>().is_some_and(|e| {
        matches!(
            e.kind(),
            std::io::ErrorKind::ConnectionReset
                | std::io::ErrorKind::ConnectionAborted
                | std::io::ErrorKind::ConnectionRefused
                | std::io::ErrorKind::TimedOut
                | std::io::ErrorKind::NotConnected
        )
    })
}

fn valid_id(id: &str) -> bool {
    !matches!(id.trim(), "" | "." | "..") && !id.chars().any(char::is_control)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Setup {
    worktree_id: String,
    #[serde(flatten)]
    state: State,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum State {
    Running,
    Failed { message: Option<String> },
    Completed { worktree: Worktree },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Worktree {
    id: String,
    project_id: String,
    server_id: Option<String>,
    #[serde(flatten)]
    checkout: PreparedWorktree,
}

impl Setup {
    fn outcome(self, project: &str, id: &str) -> Result<Option<PreparedWorktree>> {
        ensure!(
            self.worktree_id.eq_ignore_ascii_case(id),
            "Received another worktree's setup status."
        );
        match self.state {
            State::Running => Ok(None),
            State::Failed { message } => {
                bail!(WorktreeSetupFailure(
                    message
                        .filter(|m| !m.trim().is_empty())
                        .unwrap_or_else(|| "Could not create the worktree.".into())
                ))
            }
            State::Completed { worktree } => {
                ensure!(
                    worktree.id.eq_ignore_ascii_case(id)
                        && worktree.project_id.eq_ignore_ascii_case(project)
                        && !worktree.checkout.name.trim().is_empty()
                        && paths::folder_key(&worktree.checkout.path).is_some(),
                    "The server returned an unexpected worktree."
                );
                Ok(Some(worktree.checkout))
            }
        }
    }
}
