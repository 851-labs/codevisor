mod events;
#[cfg(test)]
mod tests;

use std::time::Duration;

use anyhow::{Result, bail, ensure};
use desktop_core::{Client, ServerError, segment};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use tokio::{sync::mpsc, time::sleep};

use crate::{Selection, paths};

/// Resolve the first send's worktree name. The server keys setup by `id`,
/// so retries with the same ID resume that checkout. A project-directory
/// selection always returns immediately without contacting the server.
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

pub async fn prepare_worktree(
    client: &Client,
    selection: &Selection,
    id: &str,
) -> Result<Option<PreparedWorktree>> {
    if !selection.new_worktree {
        return Ok(None);
    }
    ensure!(
        valid_id(id) && valid_id(&selection.id),
        "Missing or invalid worktree or project ID."
    );

    let job = Job {
        project: &selection.id,
        id,
    };
    let (tx, mut rx) = mpsc::channel(1);
    let result = job.follow(|request| request.send(client), &mut rx);
    tokio::pin!(result);
    let checkout = tokio::select! {
        result = &mut result => result,
        _ = events::watch(client, job, tx) => result.await,
    };
    checkout.map(Some)
}

const RECHECK: Duration = Duration::from_secs(5);

#[derive(Clone, Copy)]
struct Job<'a> {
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

enum Signal {
    Update(Setup),
    Recheck,
}

impl<'a> Job<'a> {
    async fn follow<F: Future<Output = Result<Setup>>>(
        self,
        mut request: impl FnMut(Request<'a>) -> F,
        updates: &mut mpsc::Receiver<Signal>,
    ) -> Result<PreparedWorktree> {
        let mut operation = Operation::Start;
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

            let signal = tokio::select! {
                Some(signal) = updates.recv() => signal,
                _ = sleep(RECHECK) => Signal::Recheck,
            };
            if let Signal::Update(setup) = signal
                && let Some(checkout) = setup.outcome(self.project, self.id)?
            {
                return Ok(checkout);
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
    async fn send(self, client: &Client) -> Result<Setup> {
        match self.operation {
            Operation::Status => client.get(&self.path).await,
            Operation::Start => client.post(&self.path, &json!({"id":self.id})).await,
            Operation::Create => {
                let worktree = client.post(&self.path, &json!({"id":self.id})).await?;
                Ok(Setup {
                    worktree_id: self.id.into(),
                    state: State::Completed { worktree },
                })
            }
        }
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

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Setup {
    worktree_id: String,
    #[serde(flatten)]
    state: State,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "state", rename_all = "camelCase")]
enum State {
    Running,
    Failed { message: Option<String> },
    Completed { worktree: Worktree },
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Worktree {
    id: String,
    project_id: String,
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
                bail!(
                    "{}",
                    message
                        .as_deref()
                        .filter(|m| !m.trim().is_empty())
                        .unwrap_or("Could not create the worktree.")
                )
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
