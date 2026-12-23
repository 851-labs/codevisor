use std::time::Duration;

use anyhow::{Result, bail, ensure};
use desktop_core::{Client, segment};
use futures_util::StreamExt as _;
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;
use tokio::{
    sync::{mpsc, oneshot},
    time::sleep,
};

use super::{
    api::{CloneRequest, CloneResponse, Flow, Login, clone_response, verification_link},
    progress::Progress,
};
use crate::catalog::Project;

pub(super) enum Job {
    Clone(CloneRequest),
    SignIn(String),
}

pub(super) enum Update {
    Progress(Progress),
    Log(String),
    Installing(bool),
    Verify { code: String, link: String },
    Finished(Result<Outcome>),
}

pub(super) enum Outcome {
    Cloned(Project),
    SignedIn(Option<String>),
    Cancelled,
}

type Updates = mpsc::Sender<Update>;
type Cancel = oneshot::Receiver<()>;

impl Job {
    /// Retain the cancellation receiver until the server acknowledges the
    /// initial POST. Closing the modal early must still cancel that job by ID.
    pub fn start(self, client: Client) -> (oneshot::Sender<()>, mpsc::Receiver<Update>) {
        let (stop, mut cancel) = oneshot::channel();
        let (updates, receiver) = mpsc::channel(32);
        desktop_core::spawn(async move {
            if !matches!(cancel.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
                let _ = updates.send(Update::Finished(Ok(Outcome::Cancelled))).await;
                return;
            }
            let result = match self {
                Self::Clone(request) => clone(&client, &request, &updates, cancel).await,
                Self::SignIn(host) => sign_in(&client, &host, &updates, cancel).await,
            };
            let _ = updates.send(Update::Finished(result)).await;
        });
        (stop, receiver)
    }
}

async fn sign_in(
    client: &Client,
    host: &str,
    updates: &Updates,
    mut cancel: Cancel,
) -> Result<Outcome> {
    let mut flow: Flow = client
        .post("/v1/git/auth/login", &json!({ "host": host }))
        .await?;
    let id = flow.id.clone();
    let path = format!("/v1/git/auth/login/{}", segment(&id));

    loop {
        ensure!(
            flow.id == id && flow.host.eq_ignore_ascii_case(host),
            "Unexpected Git sign-in response."
        );
        let update = match flow.state {
            Login::Starting { installing } => Update::Installing(installing),
            Login::Waiting {
                user_code,
                verification_url,
            } => {
                let link = verification_link(host, &verification_url)?;
                Update::Verify {
                    code: user_code,
                    link,
                }
            }
            Login::Complete { account } => return Ok(Outcome::SignedIn(account)),
            Login::Error { message } => {
                bail!("{}", message.as_deref().unwrap_or("Sign-in didn't finish."))
            }
            Login::Cancelled => return Ok(Outcome::Cancelled),
        };
        let _ = updates.send(update).await;
        flow = tokio::select! {
            biased;
            _ = &mut cancel => return cancel_job(client, &path).await,
            next = async {
                sleep(Duration::from_secs(1)).await;
                client.get(&path).await
            } => next?,
        };
    }
}

async fn cancel_job(client: &Client, path: &str) -> Result<Outcome> {
    client.delete::<()>(path).await?;
    Ok(Outcome::Cancelled)
}

async fn clone(
    client: &Client,
    request: &CloneRequest,
    updates: &Updates,
    cancel: Cancel,
) -> Result<Outcome> {
    let progress = clone_to_completion(client, request, updates, cancel);
    tokio::pin!(progress);
    tokio::select! {
        result = &mut progress => result,
        _ = logs(client, &request.id, updates) => progress.await,
    }
}

async fn clone_to_completion(
    client: &Client,
    request: &CloneRequest,
    updates: &Updates,
    mut cancel: Cancel,
) -> Result<Outcome> {
    let post = client
        .request(Method::POST, "/v1/projects/from-git?background=1")?
        .json(request);
    let path = format!("/v1/projects/from-git/{}", segment(&request.id));
    let mut response = clone_response(post).await?;

    loop {
        match response {
            CloneResponse::Complete(project) => return Ok(Outcome::Cloned(project.selectable()?)),
            CloneResponse::Pending { id, progress } => {
                ensure!(id.eq_ignore_ascii_case(&request.id), "Unexpected clone ID.");
                if let Some(value) = progress {
                    let _ = updates.send(Update::Progress(value)).await;
                }
            }
        }
        response = tokio::select! {
            biased;
            _ = &mut cancel => return cancel_job(client, &path).await,
            next = async {
                sleep(Duration::from_millis(500)).await;
                clone_response(client.request(Method::GET, &path)?).await
            } => next?,
        };
    }
}

const LIVE_EVENTS: &str = "/v1/events/socket?since=9007199254740991&sync=1";

async fn logs(client: &Client, id: &str, updates: &Updates) -> Result<()> {
    let mut socket = client.socket(LIVE_EVENTS).await?;
    while let Some(frame) = socket.next().await {
        let frame = frame?;
        if frame.is_close() {
            break;
        }
        if let Some(line) = log_line(&frame.into_data(), id) {
            let _ = updates.try_send(Update::Log(line));
        }
    }
    Ok(())
}

fn log_line(data: &[u8], id: &str) -> Option<String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Event<'a> {
        kind: &'a str,
        subject_id: &'a str,
        #[serde(borrow)]
        payload: Log<'a>,
    }
    #[derive(Deserialize)]
    struct Log<'a> {
        state: &'a str,
        line: String,
    }

    let event: Event = serde_json::from_slice(data).ok()?;
    if event.kind != "project.setup"
        || event.payload.state != "log"
        || !event.subject_id.eq_ignore_ascii_case(id)
    {
        return None;
    }

    let line = event.payload.line;
    if line.contains("://") && line.contains('@') {
        return None;
    }
    Some(line.chars().take(1024).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_logs_are_scoped_to_the_requested_clone_and_hide_credential_urls() {
        let event = |kind, id, line| {
            serde_json::to_vec(&json!({
                "kind":kind, "subjectId":id, "payload":{"state":"log", "line":line}
            }))
            .unwrap()
        };
        let log = event("project.setup", "CLONE", "Cloning submodules");
        assert_eq!(
            log_line(&log, "clone").as_deref(),
            Some("Cloning submodules")
        );
        assert_eq!(log_line(&log, "other"), None);
        assert_eq!(
            log_line(&event("worktree.setup", "clone", "linked"), "clone"),
            None
        );
        assert_eq!(
            log_line(
                &event("project.setup", "clone", "https://user:token@host/repo"),
                "clone"
            ),
            None
        );
    }
}
